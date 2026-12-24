import { Types } from "mongoose";
import { env } from "../config/env.js";
import { getStripeClient } from "../lib/orderFulfillment.js";
import {
  formatInvoiceTime,
  generatePaymentInvoicePdf,
  normalizeCurrency,
  type PaymentInvoiceData,
} from "../lib/paymentPdf.js";
import { OrderModel } from "../models/Order.model.js";
import { PaymentModel } from "../models/Payment.model.js";
import { UserModel } from "../models/User.model.js";

interface StripeAddressLike {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  country?: string | null;
}

interface StripeCardLike {
  brand?: string | null;
  last4?: string | null;
}

interface StripeChargeLike {
  id?: string;
  created?: number;
  refunded?: boolean;
  amount_refunded?: number;
  payment_method_details?: {
    type?: string | null;
    card?: StripeCardLike | null;
  } | null;
  refunds?: {
    data?: Array<{ id?: string; status?: string | null }>;
  } | null;
}

interface StripePaymentIntentLike {
  id?: string;
  status?: string | null;
  created?: number;
  payment_method_types?: string[] | null;
  latest_charge?: string | StripeChargeLike | null;
  charges?: { data?: StripeChargeLike[] } | null;
}

interface StripeSessionLike {
  id?: string;
  status?: string | null;
  payment_status?: string | null;
  currency?: string | null;
  amount_total?: number | null;
  created?: number;
  payment_method_types?: string[] | null;
  metadata?: Record<string, string> | null;
  payment_intent?: string | StripePaymentIntentLike | null;
  customer_details?: {
    email?: string | null;
    phone?: string | null;
    name?: string | null;
    address?: StripeAddressLike | null;
  } | null;
}

function formatStripeAddress(address?: StripeAddressLike | null): string {
  if (!address) return "";
  return [
    address.line1,
    address.line2,
    address.city,
    address.state,
    address.postal_code,
    address.country,
  ]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(", ");
}

function titleCase(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .trim();
}

function paymentMethodLabel(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "Not available";
  const normalized = raw.trim().toLowerCase();
  const labels: Record<string, string> = {
    card: "Card",
    link: "Stripe Link",
    apple_pay: "Apple Pay",
    google_pay: "Google Pay",
    us_bank_account: "US Bank Account",
    sepa_debit: "SEPA Direct Debit",
    cashapp: "Cash App Pay",
    afterpay_clearpay: "Afterpay / Clearpay",
    klarna: "Klarna",
    paypal: "PayPal",
  };
  return labels[normalized] ?? titleCase(normalized);
}

function gatewayLabel(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "Not available";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "stripe") return "Stripe";
  return titleCase(normalized);
}

function verificationSourceLabel(raw: unknown): string {
  if (raw === "webhook") return "Stripe Webhook (signed event)";
  if (raw === "verify-session") return "Stripe Checkout Session Verification (server-side)";
  if (raw === "stripe") return "Stripe Payment Gateway";
  if (raw === "database") return "Database record";
  if (typeof raw === "string" && raw.trim()) return titleCase(raw);
  return "Database record";
}

function asDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function epochToDate(seconds: unknown): Date | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(seconds * 1000);
}

function normalizeGatewayStatus(value: unknown, fallbackStatus: string): string {
  if (typeof value === "string" && value.trim()) {
    const raw = value.trim().toLowerCase();
    if (raw === "paid") return "Paid";
    if (raw === "unpaid") return "Unpaid";
    if (raw === "no_payment_required") return "No payment required";
    if (raw === "complete") return "Complete";
    if (raw === "open") return "Open";
    if (raw === "expired") return "Expired";
    if (raw === "succeeded") return "Succeeded";
    if (raw === "processing") return "Processing";
    if (raw === "requires_payment_method") return "Requires payment method";
    if (raw === "canceled" || raw === "cancelled") return "Cancelled";
    return titleCase(raw);
  }
  return titleCase(fallbackStatus);
}

export interface PaymentInvoiceResult {
  data: PaymentInvoiceData;
  fileName: string;
}

/**
 * Loads verified payment/order data from MongoDB and enriches it with
 * read-only Stripe identifiers (payment intent, gateway reference, card
 * brand/last4). Never exposes secret keys, raw card data, or tokens.
 */
export async function getPaymentInvoiceForOrder(orderId: string): Promise<PaymentInvoiceResult | null> {
  if (!Types.ObjectId.isValid(orderId)) return null;

  const order = await OrderModel.findById(orderId).lean();
  if (!order) return null;

  const rawPaymentId = order.paymentId;
  const paymentIdCandidate =
    rawPaymentId && typeof rawPaymentId === "object" && "_id" in rawPaymentId
      ? String((rawPaymentId as { _id: unknown })._id)
      : String(rawPaymentId ?? "");
  let payment = null;
  if (paymentIdCandidate && Types.ObjectId.isValid(paymentIdCandidate)) {
    payment = await PaymentModel.findById(paymentIdCandidate).lean();
  }
  if (!payment) {
    // Heal legacy/incomplete links by looking up the payment through every
    // identifier stored on the order (orderId, orderNumber, Stripe session).
    const paymentOr: Array<Record<string, unknown>> = [{ orderId: order._id }];
    if (order.orderNumber) paymentOr.push({ orderNumber: order.orderNumber });
    if (order.stripeSessionId) paymentOr.push({ stripeSessionId: order.stripeSessionId });
    payment = await PaymentModel.findOne({ $or: paymentOr })
      .sort({ createdAt: -1 })
      .lean();
  }

  const buyer = order.buyerId && Types.ObjectId.isValid(String(order.buyerId))
    ? await UserModel.findById(order.buyerId)
        .select("name email phone billingAddress")
        .lean()
    : null;

  let stripeSession: StripeSessionLike | null = null;
  const stripe = getStripeClient();
  const stripeSessionId = payment?.stripeSessionId || order.stripeSessionId || "";
  if (stripe && stripeSessionId) {
    try {
      const retrieved = await stripe.checkout.sessions.retrieve(stripeSessionId, {
        expand: ["payment_intent.latest_charge"],
      });
      const candidate = retrieved as unknown as StripeSessionLike;
      const metadataOrderId = candidate.metadata?.orderId;
      const metadataOrderNumber = candidate.metadata?.orderNumber;
      const matchesOrder =
        (metadataOrderId && metadataOrderId === String(order._id)) ||
        (metadataOrderNumber && metadataOrderNumber === order.orderNumber) ||
        (!metadataOrderId && !metadataOrderNumber);
      const matchesSession =
        !order.stripeSessionId || candidate.id === order.stripeSessionId;
      // Only trust the gateway object if it belongs to this exact order.
      if (matchesOrder && matchesSession) {
        stripeSession = candidate;
      }
    } catch {
      // Stripe may be unreachable or configured with a test/live mismatch;
      // the invoice still renders from verified database records.
      stripeSession = null;
    }
  }

  const paymentIntent: StripePaymentIntentLike | null =
    stripeSession?.payment_intent && typeof stripeSession.payment_intent === "object"
      ? stripeSession.payment_intent
      : null;
  const charge: StripeChargeLike | null =
    paymentIntent?.latest_charge && typeof paymentIntent.latest_charge === "object"
      ? paymentIntent.latest_charge
      : paymentIntent?.charges?.data?.[0] ?? null;

  const gatewayVerifiedPaid =
    stripeSession?.payment_status === "paid" &&
    (!order.stripeSessionId || stripeSession.id === order.stripeSessionId);

  const paymentIntentId = String(
    payment?.stripePaymentIntentId ||
      (typeof stripeSession?.payment_intent === "string"
        ? stripeSession.payment_intent
        : paymentIntent?.id) ||
      ""
  ).trim();

  const cardLast4Raw = payment?.cardLast4 || charge?.payment_method_details?.card?.last4 || "";
  const cardLast4 = /^\d{4}$/.test(String(cardLast4Raw)) ? String(cardLast4Raw) : "";
  const cardBrand =
    payment?.cardBrand || charge?.payment_method_details?.card?.brand || "";
  const gatewayReferenceId = String(
    payment?.gatewayReferenceId || charge?.id || stripeSession?.id || ""
  ).trim();

  const verificationSource = verificationSourceLabel(
    payment?.validationDetails?.verifiedSource ?? (gatewayVerifiedPaid ? "stripe" : "database")
  );
  const validatedAt =
    asDate(payment?.validatedAt) ||
    (gatewayVerifiedPaid && charge ? epochToDate(charge.created) : null) ||
    null;

  const storedMethod =
    payment?.paymentMethod ||
    order.paymentMethod ||
    paymentIntent?.payment_method_types?.[0] ||
    stripeSession?.payment_method_types?.[0] ||
    charge?.payment_method_details?.type ||
    "";
  const paymentMethod = paymentMethodLabel(storedMethod);

  const currency = normalizeCurrency(
    payment?.currency || order.currency || stripeSession?.currency || "usd"
  );

  const amountPaid =
    typeof payment?.amount === "number" && Number.isFinite(payment.amount)
      ? payment.amount
      : typeof payment?.validationDetails?.amountTotal === "number" &&
          Number.isFinite(payment.validationDetails.amountTotal)
        ? payment.validationDetails.amountTotal
        : typeof order.totalAmount === "number"
          ? order.totalAmount
          : 0;

  // Payment timestamp: prefer the verified gateway payment time persisted on
  // the Payment record, then the live Stripe timestamps, then validation or
  // creation time stored in MongoDB.
  const paymentDate =
    asDate(payment?.paidAt) ||
    epochToDate(charge?.created) ||
    epochToDate(paymentIntent?.created) ||
    epochToDate(stripeSession?.created) ||
    asDate(payment?.validatedAt) ||
    asDate(payment?.createdAt) ||
    asDate(order.createdAt) ||
    null;

  const stripeBillingAddress = formatStripeAddress(
    stripeSession?.customer_details?.address
  );

  const customer = {
    name: order.buyerName || buyer?.name || stripeSession?.customer_details?.name || "Customer",
    email:
      order.buyerEmail ||
      buyer?.email ||
      payment?.buyerEmail ||
      stripeSession?.customer_details?.email ||
      "",
    phone: buyer?.phone || stripeSession?.customer_details?.phone || "",
    billingAddress:
      order.billingAddress || buyer?.billingAddress || stripeBillingAddress || "",
  };

  let subtotal = Number.isFinite(Number(order.subtotal)) ? Number(order.subtotal) : 0;
  const discount = Number.isFinite(Number(order.discountAmount))
    ? Number(order.discountAmount)
    : 0;
  const tax = Number.isFinite(Number(order.taxAmount)) ? Number(order.taxAmount) : 0;
  const shipping = Number.isFinite(Number(order.shippingAmount))
    ? Number(order.shippingAmount)
    : 0;
  const total = Number.isFinite(Number(order.totalAmount))
    ? Number(order.totalAmount)
    : amountPaid;

  const items = (order.items ?? []).map((item) => {
    const quantity = Number.isFinite(Number(item.quantity)) && Number(item.quantity) > 0
      ? Number(item.quantity)
      : 1;
    const effectiveUnitPrice = Number.isFinite(Number(item.unitPrice))
      ? Number(item.unitPrice)
      : 0;
    const regularUnitPrice = Number.isFinite(Number(item.regularPrice))
      ? Number(item.regularPrice)
      : effectiveUnitPrice;
    // When a discount exists, the stored order subtotal is based on the
    // regular price and discountAmount captures the reduction.
    const unitPrice =
      discount > 0 && regularUnitPrice >= effectiveUnitPrice
        ? regularUnitPrice
        : effectiveUnitPrice;
    return {
      title: item.title || "Digital Product",
      quantity,
      unitPrice,
      subtotal: Number((unitPrice * quantity).toFixed(2)),
    };
  });

  if (!Number.isFinite(Number(order.subtotal)) || Number(order.subtotal) <= 0) {
    subtotal = Number(
      items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0).toFixed(2)
    );
  }

  let refundStatus: "none" | "pending" | "refunded" | "failed" =
    payment?.refundStatus === "refunded" ||
    payment?.refundStatus === "pending" ||
    payment?.refundStatus === "failed"
      ? payment.refundStatus
      : payment?.status === "refunded" || order.paymentStatus === "refunded"
        ? "refunded"
        : "none";
  let refundTransactionId = payment?.refundTransactionId || "";

  if (refundStatus === "none" && charge) {
    if (charge.refunded) {
      refundStatus = "refunded";
    } else if (
      typeof charge.amount_refunded === "number" &&
      charge.amount_refunded > 0
    ) {
      refundStatus = "refunded";
    }
    if (refundStatus === "refunded" && !refundTransactionId) {
      refundTransactionId = charge.refunds?.data?.[0]?.id || "";
      if (!refundTransactionId && charge.id && stripe) {
        try {
          const refunds = await stripe.refunds.list({ charge: charge.id, limit: 1 });
          refundTransactionId = refunds.data?.[0]?.id || "";
        } catch {
          refundTransactionId = "";
        }
      }
    }
  }

  const effectivePaymentStatus =
    refundStatus === "refunded"
      ? "refunded"
      : payment?.status || order.paymentStatus || "pending";

  const gatewayStatus = normalizeGatewayStatus(
    payment?.validationDetails?.paymentStatus ||
      stripeSession?.payment_status ||
      (gatewayVerifiedPaid ? "paid" : ""),
    effectivePaymentStatus
  );

  const data: PaymentInvoiceData = {
    invoiceNumber: `INV-${order.orderNumber}`,
    invoiceGeneratedAt: new Date(),
    orderNumber: order.orderNumber,
    orderId: String(order._id),
    orderDate: order.createdAt,
    currency,
    customer,
    items,
    subtotal,
    discount,
    tax,
    shipping,
    total,
    payment: {
      method: paymentMethod,
      provider: gatewayLabel(
        payment?.gateway || (order.stripeSessionId || stripeSessionId ? "stripe" : "")
      ),
      status: effectivePaymentStatus,
      paymentDate,
      paymentTime: paymentDate ? formatInvoiceTime(paymentDate) : "Not available",
      transactionId: payment?.transactionId || "",
      paymentIntentId,
      gatewayReferenceId,
      cardBrand,
      cardLast4,
      paidAmount: amountPaid,
    },
    verification: {
      transaction: payment?.transactionId || "",
      order: order.orderNumber,
      gatewayStatus,
      verificationSource,
      validatedAt,
    },
    refund: {
      status: refundStatus,
      transactionId: refundTransactionId,
    },
    business: {
      name: env.businessName,
      address: env.businessAddress,
      supportEmail: env.supportEmail,
      supportPhone: env.supportPhone,
    },
  };

  const safeOrderNumber = String(order.orderNumber || order._id).replace(/[^A-Za-z0-9_-]/g, "");
  return {
    data,
    fileName: `pixelmart-payment-invoice-${safeOrderNumber || "order"}.pdf`,
  };
}

export function renderPaymentInvoicePdf(data: PaymentInvoiceData): Buffer {
  return generatePaymentInvoicePdf(data);
}
