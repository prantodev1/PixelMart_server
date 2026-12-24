import mongoose, { Schema, Types, type Document, type Model } from "mongoose";
import type { PaymentStatus } from "./Order.model.js";

export interface IPayment extends Document {
  transactionId: string;
  orderId: Types.ObjectId;
  orderNumber: string;
  buyerId: Types.ObjectId;
  buyerEmail: string;
  gateway: "stripe";
  amount: number;
  currency: string;
  status: PaymentStatus;
  stripeSessionId: string;
  stripePaymentIntentId?: string;
  gatewayReferenceId?: string;
  paymentMethod?: string;
  cardBrand?: string;
  cardLast4?: string;
  refundStatus?: "none" | "pending" | "refunded" | "failed";
  refundTransactionId?: string;
  refundAmount?: number;
  paidAt?: Date | null;
  validationDetails?: {
    paymentStatus?: string;
    customerEmail?: string | null;
    amountTotal?: number | null;
    verifiedSource?: "verify-session" | "webhook";
  };
  validatedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    transactionId: { type: String, required: true, unique: true, trim: true },
    orderId: { type: Schema.Types.ObjectId, ref: "Order", required: true, index: true },
    orderNumber: { type: String, required: true },
    buyerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    buyerEmail: { type: String, required: true, lowercase: true },
    gateway: { type: String, enum: ["stripe"], default: "stripe" },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: "usd", lowercase: true },
    status: {
      type: String,
      enum: ["pending", "paid", "failed", "cancelled", "refunded"],
      default: "pending",
      index: true,
    },
    stripeSessionId: { type: String, default: "", index: true },
    stripePaymentIntentId: { type: String, default: "" },
    gatewayReferenceId: { type: String, default: "" },
    paymentMethod: { type: String, default: "", trim: true },
    cardBrand: { type: String, default: "", trim: true },
    cardLast4: { type: String, default: "", trim: true },
    refundStatus: {
      type: String,
      enum: ["none", "pending", "refunded", "failed"],
      default: "none",
    },
    refundTransactionId: { type: String, default: "", trim: true },
    refundAmount: { type: Number, default: 0, min: 0 },
    paidAt: { type: Date, default: null },
    validationDetails: {
      type: {
        paymentStatus: String,
        customerEmail: { type: String, default: null },
        amountTotal: { type: Number, default: null },
        verifiedSource: { type: String, enum: ["verify-session", "webhook"] },
      },
      default: {},
    },
    validatedAt: { type: Date, default: null },
  },
  {
    collection: "payments",
    timestamps: true,
  }
);

paymentSchema.index({ status: 1, createdAt: -1 });

export const PaymentModel: Model<IPayment> =
  (mongoose.models.Payment as Model<IPayment>) ||
  mongoose.model<IPayment>("Payment", paymentSchema);
