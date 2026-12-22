import mongoose, { Schema, Types, type Document, type Model } from "mongoose";

export interface IReview extends Document {
  productId: Types.ObjectId;
  productTitle: string;
  sellerId: Types.ObjectId;
  buyerId: Types.ObjectId;
  buyerName: string;
  buyerImage?: string;
  orderId: Types.ObjectId;
  rating: number;
  comment: string;
  isRemoved: boolean;
  moderationReason: string;
  moderatedBy?: string;
  moderatedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const reviewSchema = new Schema<IReview>(
  {
    productId: { type: Schema.Types.ObjectId, ref: "Product", required: true, index: true },
    productTitle: { type: String, required: true },
    sellerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    buyerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    buyerName: { type: String, required: true },
    buyerImage: { type: String, default: "" },
    orderId: { type: Schema.Types.ObjectId, ref: "Order", required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, required: true, trim: true, maxlength: 1000 },
    isRemoved: { type: Boolean, default: false, index: true },
    moderationReason: { type: String, default: "", trim: true },
    moderatedBy: { type: String, default: "" },
    moderatedAt: { type: Date, default: null },
  },
  {
    collection: "reviews",
    timestamps: true,
  }
);

reviewSchema.index({ productId: 1, buyerId: 1 }, { unique: true });
reviewSchema.index({ sellerId: 1, isRemoved: 1, createdAt: -1 });

export const ReviewModel: Model<IReview> =
  (mongoose.models.Review as Model<IReview>) ||
  mongoose.model<IReview>("Review", reviewSchema);
