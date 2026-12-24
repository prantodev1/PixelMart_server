import mongoose from "mongoose";
import Stripe from "stripe";
import { env } from "../config/env.js";
import { AppError } from "../middlewares/errorHandler.js";
import { OrderModel, type FulfillmentStatus, type PaymentStatus } from "../models/Order.model.js";
import { PaymentModel } from "../models/Payment.model.js";
import { ProductModel } from "../models/Product.model.js";

let stripeClient: Stripe | null = null;

export function getStripeClient(): Stripe | null {
  if (!env.stripeSecretKey || env.stripeSecretKey.includes("your_stripe")) {
    return null;
  }
  if (!stripeClient) {
    stripeClient = new Stripe(env.stripeSecretKey);
  }
  return stripeClient;
}

export interface OrderRecordForFulfillment {
  _id: unknown;
  buyerEmail: string;
  totalAmount: number;
  paymentStatus: PaymentStatus;
  orderStatus: string;
  fulfillmentStatus?: FulfillmentStatus;
  fulfillmentLockUntil?: Date | null;
  stripeSessionId?: string;
  items: Array<{
    productId: unknown;
    quantity: number;
    salesRecorded?: boolean;
  }>;
}

export interface StripeChargeLike {
  id?: string;
  created?: number;
  paid?: boolean;
  payment_method_details?: {
    type?: string | null;
    card?: { brand?: string | null; last4?: string | null } | null;
  } | null;
}

export interface StripePaymentIntentLike {
  id: string;
  status?: string | null;
  created?: number;
  payment_method_types?: string[] | null;
  latest_charge?: string | StripeChargeLike | null;
  charges?: { data?: StripeChargeLike[] } | null;
}

export interface StripeSessionLike {
  id: string;
  payment_status: string;
  status?: string | null;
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
  } | null;
}

export interface FulfillmentStore {
  findOrderById: (orderId: string) => Promise<OrderRecordForFulfillment | null>;
  acquireLease: (
    orderId: string,
    now: Date,
    lockUntil: Date
  ) => Promise<OrderRecordForFulfillment | null>;
  releaseLease: (orderId: string) => Promise<void>;
  markPaymentPaid: (params: {
    orderId: string;
    stripeSessionId: string;
    paymentIntentId: string;
    validatedAt: Date;
    paymentStatus: string;
    customerEmail: string;
    amountTotal: number;
    verifiedSource: "verify-session" | "webhook";
    gatewayReferenceId?: string;
    paymentMethod?: string;
    cardBrand?: string;
    cardLast4?: string;
    paidAt?: Date | null;
  }) => Promise<void>;
  incrementProductSales: (productId: string, quantity: number) => Promise<void>;
  markOrderItemSalesRecorded: (orderId: string, productId: string) => Promise<void>;
  finalizeOrderPaid: (
    orderId: string,
    stripeSessionId: string
  ) => Promise<OrderRecordForFulfillment | null>;
  tryRunTransaction?: (
    fn: (txStore: FulfillmentStore) => Promise<OrderRecordForFulfillment | null>
  ) => Promise<{ supported: boolean; result: OrderRecordForFulfillment | null }>;
}

function isReplicaSetUnsupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("Transaction numbers are only allowed on a replica set") ||
    msg.includes("does not support transactions")
  );
}

export function createMongooseStore(session?: mongoose.ClientSession): FulfillmentStore {
  const sessionOpt = session ? { session } : {};

  return {
    async findOrderById(orderId) {
      return OrderModel.findById(orderId, null, sessionOpt).lean();
    },
    async acquireLease(orderId, now, lockUntil) {
      return OrderModel.findOneAndUpdate(
        {
          _id: orderId,
          fulfillmentStatus: { $ne: "completed" },
          $or: [
            { fulfillmentStatus: { $ne: "processing" } },
            { fulfillmentLockUntil: { $lt: now } },
            { fulfillmentLockUntil: null },
          ],
        },
        {
          $set: {
            fulfillmentStatus: "processing",
            fulfillmentLockUntil: lockUntil,
          },
        },
        { new: true, ...sessionOpt }
      ).lean();
    },
    async releaseLease(orderId) {
      await OrderModel.updateOne(
        { _id: orderId, fulfillmentStatus: "processing" },
        { $set: { fulfillmentStatus: "none", fulfillmentLockUntil: null } },
        sessionOpt
      );
    },
    async markPaymentPaid(params) {
      const setFields: Record<string, unknown> = {
        status: "paid",
        stripeSessionId: params.stripeSessionId,
        stripePaymentIntentId: params.paymentIntentId,
        validatedAt: params.validatedAt,
        validationDetails: {
          paymentStatus: params.paymentStatus,
          customerEmail: params.customerEmail,
          amountTotal: params.amountTotal,
          verifiedSource: params.verifiedSource,
        },
      };
      if (params.gatewayReferenceId) {
        setFields.gatewayReferenceId = params.gatewayReferenceId;
      }
      if (params.paymentMethod) {
        setFields.paymentMethod = params.paymentMethod;
      }
      if (params.cardBrand) {
        setFields.cardBrand = params.cardBrand;
      }
      if (params.cardLast4 && /^\d{4}$/.test(params.cardLast4)) {
        setFields.cardLast4 = params.cardLast4;
      }
      if (params.paidAt) {
        setFields.paidAt = params.paidAt;
      }

      await PaymentModel.updateOne(
        { orderId: params.orderId },
        { $set: setFields },
        sessionOpt
      );
    },
    async incrementProductSales(productId, quantity) {
      await ProductModel.updateOne(
        { _id: productId },
        { $inc: { totalSales: quantity } },
        sessionOpt
      );
    },
    async markOrderItemSalesRecorded(orderId, productId) {
      await OrderModel.updateOne(
        { _id: orderId, "items.productId": productId },
        { $set: { "items.$.salesRecorded": true } },
        sessionOpt
      );
    },
    async finalizeOrderPaid(orderId, stripeSessionId) {
      return OrderModel.findByIdAndUpdate(
        orderId,
        {
          $set: {
            paymentStatus: "paid",
            orderStatus: "completed",
            fulfillmentStatus: "completed",
            fulfillmentLockUntil: null,
            stripeSessionId,
          },
        },
        { new: true, ...sessionOpt }
      ).lean();
    },
    async tryRunTransaction(fn) {
      if (session) {
        return { supported: false, result: null };
      }
      const mongoSession = await mongoose.startSession();
      try {
        let txResult: OrderRecordForFulfillment | null = null;
        await mongoSession.withTransaction(async () => {
          const txStore = createMongooseStore(mongoSession);
          txResult = await fn(txStore);
        });
        return { supported: true, result: txResult };
      } catch (err) {
        if (isReplicaSetUnsupportedError(err)) {
          return { supported: false, result: null };
        }
        throw err;
      } finally {
        await mongoSession.endSession();
      }
    },
  };
}

export function validateStripeSessionForOrder(
  order: OrderRecordForFulfillment,
  stripeSession: StripeSessionLike
): void {
  const orderId = String(order._id);

  if (stripeSession.metadata?.orderId !== orderId) {
    throw new AppError("Stripe session order metadata does not match this order.", 400);
  }

  if (order.stripeSessionId && stripeSession.id !== order.stripeSessionId) {
    throw new AppError("Stripe session ID does not match the initiated checkout session.", 400);
  }

  if (stripeSession.payment_status !== "paid") {
    throw new AppError("Payment has not been marked as paid by Stripe.", 402);
  }

  const currency = (stripeSession.currency || "usd").toLowerCase();
  if (currency !== "usd") {
    throw new AppError(`Unexpected payment currency (${currency}). Expected USD.`, 400);
  }

  const expectedMinorUnits = Math.round(Number(order.totalAmount) * 100);
  if (
    typeof stripeSession.amount_total !== "number" ||
    stripeSession.amount_total !== expectedMinorUnits
  ) {
    throw new AppError(
      "Stripe paid amount does not match the server-calculated order total.",
      400
    );
  }
}

async function executeFulfillmentSteps(params: {
  orderId: string;
  stripeSession: StripeSessionLike;
  verifiedSource: "verify-session" | "webhook";
  store: FulfillmentStore;
  useLease: boolean;
}): Promise<OrderRecordForFulfillment | null> {
  const { orderId, stripeSession, verifiedSource, store, useLease } = params;

  const existing = await store.findOrderById(orderId);
  if (!existing) {
    return null;
  }

  validateStripeSessionForOrder(existing, stripeSession);

  if (existing.paymentStatus === "paid" && existing.fulfillmentStatus === "completed") {
    return existing;
  }

  let leasedOrder: OrderRecordForFulfillment | null = existing;

  if (useLease) {
    const now = new Date();
    const lockUntil = new Date(now.getTime() + 30_000);
    leasedOrder = await store.acquireLease(orderId, now, lockUntil);

    if (!leasedOrder) {
      // Another worker holds the active lease or just finished; poll briefly for completion
      for (let attempt = 0; attempt < 15; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        const current = await store.findOrderById(orderId);
        if (!current) return null;
        if (current.paymentStatus === "paid" && current.fulfillmentStatus === "completed") {
          return current;
        }
        if (current.fulfillmentStatus !== "processing") {
          leasedOrder = await store.acquireLease(
            orderId,
            new Date(),
            new Date(Date.now() + 30_000)
          );
          if (leasedOrder) break;
        }
      }
      if (!leasedOrder) {
        throw new AppError("Order fulfillment is currently in progress. Please retry.", 409);
      }
    }
  }

  try {
    const paymentIntentObj =
      stripeSession.payment_intent && typeof stripeSession.payment_intent === "object"
        ? stripeSession.payment_intent
        : null;
    const paymentIntentId =
      typeof stripeSession.payment_intent === "string"
        ? stripeSession.payment_intent
        : paymentIntentObj?.id || "";

    const latestChargeObj =
      paymentIntentObj?.latest_charge && typeof paymentIntentObj.latest_charge === "object"
        ? paymentIntentObj.latest_charge
        : paymentIntentObj?.charges?.data?.[0] ?? null;
    const latestChargeId =
      latestChargeObj?.id ||
      (typeof paymentIntentObj?.latest_charge === "string"
        ? paymentIntentObj.latest_charge
        : "");
    const chargeCard = latestChargeObj?.payment_method_details?.card;
    const cardBrand =
      typeof chargeCard?.brand === "string" ? chargeCard.brand.trim() : "";
    const cardLast4 =
      typeof chargeCard?.last4 === "string" && /^\d{4}$/.test(chargeCard.last4.trim())
        ? chargeCard.last4.trim()
        : "";
    const paymentMethod =
      stripeSession.payment_method_types?.[0] ||
      paymentIntentObj?.payment_method_types?.[0] ||
      latestChargeObj?.payment_method_details?.type ||
      "";
    const epochToDate = (seconds: unknown): Date | null =>
      typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
        ? new Date(seconds * 1000)
        : null;
    const paidAt =
      epochToDate(latestChargeObj?.created) ||
      epochToDate(paymentIntentObj?.created) ||
      epochToDate(stripeSession.created) ||
      new Date();

    await store.markPaymentPaid({
      orderId,
      stripeSessionId: stripeSession.id,
      paymentIntentId,
      validatedAt: new Date(),
      paymentStatus: stripeSession.payment_status,
      customerEmail: stripeSession.customer_details?.email ?? leasedOrder.buyerEmail,
      amountTotal:
        typeof stripeSession.amount_total === "number"
          ? stripeSession.amount_total / 100
          : leasedOrder.totalAmount,
      verifiedSource,
      gatewayReferenceId: latestChargeId,
      paymentMethod,
      cardBrand,
      cardLast4,
      paidAt,
    });

    for (const item of leasedOrder.items) {
      if (!item.salesRecorded) {
        const productId = String(item.productId);
        await store.incrementProductSales(productId, item.quantity);
        await store.markOrderItemSalesRecorded(orderId, productId);
      }
    }

    return await store.finalizeOrderPaid(orderId, stripeSession.id);
  } catch (error) {
    if (useLease) {
      await store.releaseLease(orderId);
    }
    throw error;
  }
}

export async function fulfillPaidOrder(params: {
  orderId: string;
  stripeSession: StripeSessionLike;
  verifiedSource: "verify-session" | "webhook";
  store?: FulfillmentStore;
}): Promise<OrderRecordForFulfillment | null> {
  const activeStore = params.store ?? createMongooseStore();

  const initialOrder = await activeStore.findOrderById(params.orderId);
  if (!initialOrder) {
    return null;
  }

  validateStripeSessionForOrder(initialOrder, params.stripeSession);

  if (
    initialOrder.paymentStatus === "paid" &&
    initialOrder.fulfillmentStatus === "completed"
  ) {
    return initialOrder;
  }

  if (activeStore.tryRunTransaction) {
    const txOutcome = await activeStore.tryRunTransaction(async (txStore) =>
      executeFulfillmentSteps({
        orderId: params.orderId,
        stripeSession: params.stripeSession,
        verifiedSource: params.verifiedSource,
        store: txStore,
        useLease: false,
      })
    );
    if (txOutcome.supported) {
      return txOutcome.result;
    }
  }

  return executeFulfillmentSteps({
    orderId: params.orderId,
    stripeSession: params.stripeSession,
    verifiedSource: params.verifiedSource,
    store: activeStore,
    useLease: true,
  });
}
