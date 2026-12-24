import mongoose, { Schema, Types, type Document, type Model } from "mongoose";

export type PaymentStatus = "pending" | "paid" | "failed" | "cancelled" | "refunded";
export type OrderStatus = "pending" | "completed" | "cancelled";

export interface IOrderItem {
  productId: Types.ObjectId;
  title: string;
  thumbnailUrl: string;
  fileType: string;
  fileSizeLabel: string;
  sellerId: Types.ObjectId;
  sellerName: string;
  regularPrice: number;
  unitPrice: number;
  quantity: number;
  commissionRate: number;
  commissionAmount: number;
  sellerNetAmount: number;
  salesRecorded: boolean;
  downloadCount: number;
  lastDownloadedAt?: Date | null;
}

export type FulfillmentStatus = "none" | "processing" | "completed";

export interface IOrder extends Document {
  orderNumber: string;
  buyerId: Types.ObjectId;
  buyerName: string;
  buyerEmail: string;
  items: IOrderItem[];
  subtotal: number;
  discountAmount: number;
  totalAmount: number;
  currency?: string;
  taxAmount?: number;
  shippingAmount?: number;
  billingAddress?: string;
  paymentMethod?: string;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  fulfillmentStatus: FulfillmentStatus;
  fulfillmentLockUntil?: Date | null;
  stripeSessionId?: string;
  paymentId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const orderItemSchema = new Schema<IOrderItem>(
  {
    productId: { type: Schema.Types.ObjectId, ref: "Product", required: true },
    title: { type: String, required: true },
    thumbnailUrl: { type: String, required: true },
    fileType: { type: String, required: true },
    fileSizeLabel: { type: String, required: true },
    sellerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    sellerName: { type: String, required: true },
    regularPrice: { type: Number, required: true, min: 0 },
    unitPrice: { type: Number, required: true, min: 0 },
    quantity: { type: Number, default: 1, min: 1 },
    commissionRate: { type: Number, default: 0.1 },
    commissionAmount: { type: Number, required: true, min: 0 },
    sellerNetAmount: { type: Number, required: true, min: 0 },
    salesRecorded: { type: Boolean, default: false },
    downloadCount: { type: Number, default: 0, min: 0 },
    lastDownloadedAt: { type: Date, default: null },
  },
  { _id: false }
);

const orderSchema = new Schema<IOrder>(
  {
    orderNumber: { type: String, required: true, unique: true, trim: true },
    buyerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    buyerName: { type: String, required: true },
    buyerEmail: { type: String, required: true, lowercase: true },
    items: { type: [orderItemSchema], required: true },
    subtotal: { type: Number, required: true, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: "usd", lowercase: true },
    taxAmount: { type: Number, default: 0, min: 0 },
    shippingAmount: { type: Number, default: 0, min: 0 },
    billingAddress: { type: String, default: "", trim: true },
    paymentMethod: { type: String, default: "", trim: true },
    paymentStatus: {
      type: String,
      enum: ["pending", "paid", "failed", "cancelled", "refunded"],
      default: "pending",
      index: true,
    },
    orderStatus: {
      type: String,
      enum: ["pending", "completed", "cancelled"],
      default: "pending",
      index: true,
    },
    fulfillmentStatus: {
      type: String,
      enum: ["none", "processing", "completed"],
      default: "none",
      index: true,
    },
    fulfillmentLockUntil: { type: Date, default: null },
    stripeSessionId: { type: String, default: "", index: true },
    paymentId: { type: Schema.Types.ObjectId, ref: "Payment" },
  },
  {
    collection: "orders",
    timestamps: true,
  }
);

orderSchema.index({ buyerId: 1, createdAt: -1 });
orderSchema.index({ "items.sellerId": 1, paymentStatus: 1, createdAt: -1 });
orderSchema.index({ paymentStatus: 1, createdAt: -1 });

export const OrderModel: Model<IOrder> =
  (mongoose.models.Order as Model<IOrder>) || mongoose.model<IOrder>("Order", orderSchema);
