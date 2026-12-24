import crypto from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { env } from "../config/env.js";
import { fulfillPaidOrder, getStripeClient } from "../lib/orderFulfillment.js";
import { evaluateReviewEligibility, type ReviewSummaryForViewer } from "../lib/reviewEligibility.js";
import { getPrivateStorage } from "../lib/storage.js";
import { AppError } from "../middlewares/errorHandler.js";
import { verifyBuyer, verifySeller, verifyToken } from "../middlewares/auth.middleware.js";
import { OrderModel } from "../models/Order.model.js";
import { PaymentModel } from "../models/Payment.model.js";
import { ProductModel } from "../models/Product.model.js";
import { ReviewModel } from "../models/Review.model.js";
import {
  getPaymentInvoiceForOrder,
  renderPaymentInvoicePdf,
} from "../services/paymentInvoice.service.js";

const ordersRouter = Router();

const checkoutSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().trim().min(1),
      })
    )
    .min(1, "At least one product is required for checkout."),
});

const verifyPaymentSchema = z.object({
  sessionId: z.string().trim().min(1),
  orderId: z.string().trim().min(1),
});

const cancelOrderSchema = z.object({
  orderId: z.string().trim().min(1),
});

// Stripe webhook handler (mounted before express.json() in app.ts)
export async function stripeWebhookHandler(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const stripe = getStripeClient();
    if (!stripe || !env.stripeWebhookSecret) {
      res.status(503).json({ success: false, message: "Stripe webhook is not configured." });
      return;
    }

    const sig = req.headers["stripe-signature"];
    if (!sig || typeof sig !== "string") {
      throw new AppError("Missing Stripe signature header.", 400);
    }

    const event = stripe.webhooks.constructEvent(
      req.body as Buffer,
      sig,
      env.stripeWebhookSecret
    );

    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded"
    ) {
      const session = event.data.object;
      const orderId = session.metadata?.orderId;
      if (orderId && Types.ObjectId.isValid(orderId)) {
        // Enrich the webhook session with the charge/card details once so the
        // verified Payment document stores complete gateway metadata.
        let verifiedSession = session;
        try {
          const expanded = await stripe.checkout.sessions.retrieve(session.id, {
            expand: ["payment_intent.latest_charge"],
          });
          if (
            expanded &&
            expanded.payment_status === session.payment_status &&
            expanded.metadata?.orderId === session.metadata?.orderId
          ) {
            verifiedSession = expanded;
          }
        } catch {
          // Fall back to the signed webhook session payload if retrieval fails.
        }
        await fulfillPaidOrder({
          orderId,
          stripeSession: verifiedSession,
          verifiedSource: "webhook",
        });
      }
    } else if (
      event.type === "checkout.session.expired" ||
      event.type === "checkout.session.async_payment_failed"
    ) {
      const session = event.data.object;
      const orderId = session.metadata?.orderId;
      if (orderId && Types.ObjectId.isValid(orderId)) {
        await OrderModel.updateOne(
          { _id: orderId, paymentStatus: "pending" },
          { $set: { paymentStatus: "failed" } }
        );
        await PaymentModel.updateOne(
          { orderId, status: "pending" },
          { $set: { status: "failed" } }
        );
      }
    }

    res.status(200).json({ received: true });
  } catch (error) {
    next(error);
  }
}

// Buyer: Initiate Stripe Checkout (all prices & commissions computed server-side)
ordersRouter.post(
  "/checkout",
  verifyToken,
  verifyBuyer,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const stripe = getStripeClient();
      if (!stripe) {
        throw new AppError(
          "Stripe payment gateway is not configured. Set STRIPE_SECRET_KEY in server .env.",
          503
        );
      }

      const parsed = checkoutSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(parsed.error.issues[0]?.message ?? "Invalid checkout payload.", 400);
      }

      const uniqueProductIds = Array.from(
        new Set(parsed.data.items.map((item) => item.productId))
      );

      for (const id of uniqueProductIds) {
        if (!Types.ObjectId.isValid(id)) {
          throw new AppError("Invalid product ID in cart.", 400);
        }
      }

      const products = await ProductModel.find({
        _id: { $in: uniqueProductIds },
        status: "approved",
      }).lean();

      if (products.length !== uniqueProductIds.length) {
        throw new AppError("One or more selected products are unavailable or unapproved.", 400);
      }

      for (const product of products) {
        if (String(product.sellerId) === req.user!.id) {
          throw new AppError("You cannot purchase your own product.", 400);
        }
      }

      let subtotal = 0;
      let totalAmount = 0;

      const orderItems = products.map((product) => {
        const regularPrice = Number(product.regularPrice);
        const unitPrice = Number(product.effectivePrice);
        const commissionRate = 0.1;
        const commissionAmount = Number((unitPrice * commissionRate).toFixed(2));
        const sellerNetAmount = Number((unitPrice - commissionAmount).toFixed(2));

        subtotal += regularPrice;
        totalAmount += unitPrice;

        return {
          productId: product._id,
          title: product.title,
          thumbnailUrl: product.thumbnailUrl,
          fileType: product.fileType,
          fileSizeLabel: product.fileSizeLabel,
          sellerId: product.sellerId,
          sellerName: product.sellerName,
          regularPrice,
          unitPrice,
          quantity: 1,
          commissionRate,
          commissionAmount,
          sellerNetAmount,
          downloadCount: 0,
          lastDownloadedAt: null,
        };
      });

      subtotal = Number(subtotal.toFixed(2));
      totalAmount = Number(totalAmount.toFixed(2));
      const discountAmount = Number(Math.max(0, subtotal - totalAmount).toFixed(2));

      const orderNumber = `PM-${Date.now().toString(36).toUpperCase()}-${crypto
        .randomUUID()
        .slice(0, 4)
        .toUpperCase()}`;

      let createdOrderId: unknown = null;
      let createdPaymentId: unknown = null;
      let createdStripeSessionId: string | null = null;

      try {
        const order = await OrderModel.create({
          orderNumber,
          buyerId: req.user!.id,
          buyerName: req.user!.name,
          buyerEmail: req.user!.email,
          items: orderItems,
          subtotal,
          discountAmount,
          totalAmount,
          paymentStatus: "pending",
          orderStatus: "pending",
        });
        createdOrderId = order._id;

        const transactionId = `TXN-${Date.now().toString(36).toUpperCase()}-${crypto
          .randomUUID()
          .slice(0, 6)
          .toUpperCase()}`;

        const payment = await PaymentModel.create({
          transactionId,
          orderId: order._id,
          orderNumber,
          buyerId: req.user!.id,
          buyerEmail: req.user!.email,
          gateway: "stripe",
          amount: totalAmount,
          currency: "usd",
          status: "pending",
        });
        createdPaymentId = payment._id;

        order.paymentId = payment._id;
        await order.save();

        const session = await stripe.checkout.sessions.create({
          mode: "payment",
          customer_email: req.user!.email,
          line_items: orderItems.map((item) => ({
            price_data: {
              currency: "usd",
              product_data: {
                name: item.title,
                description: `${item.fileType} digital asset by ${item.sellerName}`,
              },
              unit_amount: Math.round(item.unitPrice * 100),
            },
            quantity: 1,
          })),
          metadata: {
            orderId: String(order._id),
            orderNumber,
            buyerId: req.user!.id,
          },
          billing_address_collection: "auto",
          success_url: `${env.clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}&order_id=${order._id}`,
          cancel_url: `${env.clientUrl}/payment/cancelled?order_id=${order._id}`,
        });
        createdStripeSessionId = session.id;

        order.stripeSessionId = session.id;
        payment.stripeSessionId = session.id;
        await Promise.all([order.save(), payment.save()]);

        res.status(201).json({
          success: true,
          data: {
            orderId: order._id,
            orderNumber,
            sessionId: session.id,
            checkoutUrl: session.url,
          },
        });
      } catch (error) {
        if (createdStripeSessionId) {
          await stripe.checkout.sessions
            .expire(createdStripeSessionId)
            .catch(() => undefined);
        }
        if (createdOrderId) {
          await PaymentModel.deleteMany({ orderId: createdOrderId }).catch(() => undefined);
          await OrderModel.deleteOne({ _id: createdOrderId }).catch(() => undefined);
        } else if (createdPaymentId) {
          await PaymentModel.deleteOne({ _id: createdPaymentId }).catch(() => undefined);
        }
        throw error;
      }
    } catch (error) {
      next(error);
    }
  }
);

// Buyer: Verify Stripe Checkout Session server-side before unlocking downloads
ordersRouter.post(
  "/verify-payment",
  verifyToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const stripe = getStripeClient();
      if (!stripe) {
        throw new AppError("Stripe payment gateway is not configured.", 503);
      }

      const parsed = verifyPaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError("Session ID and Order ID are required.", 400);
      }

      const { sessionId, orderId } = parsed.data;
      if (!Types.ObjectId.isValid(orderId)) {
        throw new AppError("Invalid order ID.", 400);
      }

      const order = await OrderModel.findById(orderId);
      if (!order) {
        throw new AppError("Order not found.", 404);
      }

      if (String(order.buyerId) !== req.user!.id && req.user!.role !== "admin") {
        throw new AppError("Forbidden: you cannot verify another user's order.", 403);
      }

      const session = await stripe.checkout.sessions.retrieve(sessionId, {
        expand: ["payment_intent.latest_charge"],
      });
      if (
        !session ||
        session.metadata?.orderId !== String(order._id) ||
        (order.stripeSessionId && session.id !== order.stripeSessionId)
      ) {
        throw new AppError("Payment session does not match this order.", 400);
      }

      if (session.payment_status !== "paid") {
        const paymentIntentObj =
          session.payment_intent && typeof session.payment_intent === "object"
            ? session.payment_intent
            : null;
        const intentFailed =
          Boolean(paymentIntentObj?.last_payment_error) ||
          paymentIntentObj?.status === "canceled";

        if (session.status === "expired" || intentFailed) {
          await OrderModel.updateOne(
            { _id: order._id, paymentStatus: "pending" },
            { $set: { paymentStatus: "failed" } }
          );
          await PaymentModel.updateOne(
            { orderId: order._id, status: "pending" },
            { $set: { status: "failed" } }
          );
          throw new AppError("Stripe payment failed or checkout session expired.", 402);
        }

        throw new AppError(
          "Payment is still pending. Please complete Stripe checkout to unlock downloads.",
          402
        );
      }

      const verifiedOrder = await fulfillPaidOrder({
        orderId: String(order._id),
        stripeSession: session,
        verifiedSource: "verify-session",
      });

      res.status(200).json({
        success: true,
        message: "Payment verified and downloads unlocked.",
        data: verifiedOrder,
      });
    } catch (error) {
      next(error);
    }
  }
);

// Buyer: Cancel an unpaid pending order
ordersRouter.post(
  "/cancel",
  verifyToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = cancelOrderSchema.safeParse(req.body);
      if (!parsed.success || !Types.ObjectId.isValid(parsed.data.orderId)) {
        throw new AppError("Valid order ID is required.", 400);
      }

      const order = await OrderModel.findById(parsed.data.orderId);
      if (!order) {
        throw new AppError("Order not found.", 404);
      }
      if (String(order.buyerId) !== req.user!.id) {
        throw new AppError("Forbidden.", 403);
      }
      if (order.paymentStatus === "paid") {
        res.status(200).json({ success: true, data: order });
        return;
      }
      if (order.paymentStatus === "cancelled") {
        res.status(200).json({ success: true, data: order });
        return;
      }

      if (order.stripeSessionId) {
        const stripe = getStripeClient();
        if (stripe) {
          await stripe.checkout.sessions
            .expire(order.stripeSessionId)
            .catch(() => undefined);
        }
      }

      const updated = await OrderModel.findOneAndUpdate(
        { _id: order._id, paymentStatus: { $nin: ["paid", "cancelled"] } },
        { $set: { paymentStatus: "cancelled", orderStatus: "cancelled" } },
        { new: true }
      );

      if (!updated) {
        const latest = await OrderModel.findById(order._id).lean();
        res.status(200).json({ success: true, data: latest ?? order });
        return;
      }

      await PaymentModel.updateOne(
        { orderId: order._id, status: { $ne: "paid" } },
        { $set: { status: "cancelled" } }
      );

      res.status(200).json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

// Buyer: Get logged-in buyer's purchases with backend-computed review eligibility
ordersRouter.get(
  "/my-purchases",
  verifyToken,
  verifyBuyer,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const orders = await OrderModel.find({ buyerId: req.user!.id })
        .populate("paymentId", "transactionId gateway status validatedAt")
        .sort({ createdAt: -1 })
        .lean();

      const productIds = Array.from(
        new Set(
          orders.flatMap((order) => order.items.map((item) => String(item.productId)))
        )
      );

      const [myReviews, existingProducts] = await Promise.all([
        ReviewModel.find({ buyerId: req.user!.id })
          .select("_id productId rating comment isRemoved moderationReason")
          .lean(),
        productIds.length > 0
          ? ProductModel.find({ _id: { $in: productIds } })
              .select("_id sellerId")
              .lean()
          : Promise.resolve([]),
      ]);

      const reviewByProductId = new Map<string, ReviewSummaryForViewer>();
      for (const rev of myReviews) {
        reviewByProductId.set(String(rev.productId), {
          _id: String(rev._id),
          rating: rev.rating,
          comment: rev.comment,
          isRemoved: rev.isRemoved,
          moderationReason: rev.moderationReason,
        });
      }

      const productSellerById = new Map<string, string>();
      for (const prod of existingProducts) {
        productSellerById.set(String(prod._id), String(prod.sellerId));
      }

      const enrichedOrders = orders.map((order) => {
        const isPaid = order.paymentStatus === "paid";
        return {
          ...order,
          items: order.items.map((item) => {
            const productIdStr = String(item.productId);
            const productExists = productSellerById.has(productIdStr);
            const authoritativeSellerId =
              productSellerById.get(productIdStr) ?? String(item.sellerId);
            const existingReview = reviewByProductId.get(productIdStr) ?? null;

            const eligibility = evaluateReviewEligibility({
              viewerId: req.user!.id,
              viewerRole: req.user!.role,
              sellerId: authoritativeSellerId,
              hasPaidPurchase: isPaid,
              productExists,
              existingReview,
            });

            return {
              ...item,
              canReview: eligibility.canReview,
              canEditReview: eligibility.canEditReview,
              existingReview: eligibility.existingReview,
            };
          }),
        };
      });

      res.status(200).json({ success: true, data: enrichedOrders });
    } catch (error) {
      next(error);
    }
  }
);

// Seller: Get sales items for logged-in seller's own products
ordersRouter.get(
  "/seller/sales",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sellerObjectId = new Types.ObjectId(req.user!.id);

      const salesItems = await OrderModel.aggregate([
        { $match: { paymentStatus: "paid", "items.sellerId": sellerObjectId } },
        { $unwind: "$items" },
        { $match: { "items.sellerId": sellerObjectId } },
        { $sort: { createdAt: -1 } },
        {
          $project: {
            _id: 0,
            orderId: "$_id",
            orderNumber: "$orderNumber",
            purchaseDate: "$createdAt",
            buyerName: "$buyerName",
            productId: "$items.productId",
            productTitle: "$items.title",
            quantity: "$items.quantity",
            grossSale: "$items.unitPrice",
            commissionRate: "$items.commissionRate",
            commissionAmount: "$items.commissionAmount",
            netEarnings: "$items.sellerNetAmount",
          },
        },
      ]);

      res.status(200).json({ success: true, data: salesItems });
    } catch (error) {
      next(error);
    }
  }
);

// Buyer or Admin: Downloadable payment invoice PDF (verified database + Stripe data)
ordersRouter.get(
  ["/:orderId/payment-pdf", "/:orderId/invoice", "/:orderId/payment-invoice", "/:orderId/receipt"],
  verifyToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const orderId = String(req.params.orderId);
      if (!Types.ObjectId.isValid(orderId)) {
        throw new AppError("Invalid order ID.", 400);
      }

      const orderRef = await OrderModel.findById(orderId).select("buyerId").lean();
      if (!orderRef) {
        throw new AppError("Order not found.", 404);
      }

      if (String(orderRef.buyerId) !== req.user!.id && req.user!.role !== "admin") {
        throw new AppError("Forbidden: you can only download invoices for your own orders.", 403);
      }

      const invoice = await getPaymentInvoiceForOrder(orderId);
      if (!invoice) {
        throw new AppError("Order not found.", 404);
      }

      const pdf = renderPaymentInvoicePdf(invoice.data);
      const wantsInline =
        req.query.inline === "1" ||
        req.query.inline === "true" ||
        req.query.disposition === "inline";
      const disposition = wantsInline ? "inline" : "attachment";

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Length", String(pdf.length));
      res.setHeader(
        "Content-Disposition",
        `${disposition}; filename="${invoice.fileName.replace(/["\\\r\n]/g, "")}"`
      );
      res.setHeader("Cache-Control", "private, no-store, max-age=0");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.status(200).send(pdf);
    } catch (error) {
      next(error);
    }
  }
);

// Buyer: Secure Digital File Download (verified paid purchase required)
ordersRouter.get(
  "/:orderId/download/:productId",
  verifyToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const orderId = String(req.params.orderId);
      const productId = String(req.params.productId);

      if (!Types.ObjectId.isValid(orderId) || !Types.ObjectId.isValid(productId)) {
        throw new AppError("Invalid download parameters.", 400);
      }

      const order = await OrderModel.findOne({
        _id: orderId,
        buyerId: req.user!.id,
        paymentStatus: "paid",
      });

      if (!order) {
        throw new AppError(
          "Forbidden: verified paid purchase is required to download this file.",
          403
        );
      }

      const item = order.items.find((entry) => String(entry.productId) === productId);
      if (!item) {
        throw new AppError("Product is not part of this order.", 404);
      }

      const product = await ProductModel.findById(productId)
        .select("+fileStorageKey fileName")
        .lean();

      if (!product || !product.fileStorageKey) {
        throw new AppError("Digital file record not found.", 404);
      }

      const storage = getPrivateStorage();
      const exists = await storage.exists(product.fileStorageKey);
      if (!exists) {
        throw new AppError("Stored digital file is unavailable on the server.", 404);
      }

      item.downloadCount += 1;
      item.lastDownloadedAt = new Date();
      await order.save();

      await storage.sendDownload(res, product.fileStorageKey, product.fileName);
    } catch (error) {
      next(error);
    }
  }
);

// Buyer or Admin: Get single order details
ordersRouter.get(
  "/:orderId",
  verifyToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const orderId = String(req.params.orderId);
      if (!Types.ObjectId.isValid(orderId)) {
        throw new AppError("Invalid order ID.", 400);
      }

      const order = await OrderModel.findById(orderId)
        .populate("paymentId", "transactionId gateway status validatedAt validationDetails")
        .lean();

      if (!order) {
        throw new AppError("Order not found.", 404);
      }

      if (String(order.buyerId) !== req.user!.id && req.user!.role !== "admin") {
        throw new AppError("Forbidden: you can only view your own orders.", 403);
      }

      res.status(200).json({ success: true, data: order });
    } catch (error) {
      next(error);
    }
  }
);

export default ordersRouter;
