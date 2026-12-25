import mongoose, { Schema, Types, type Document, type Model } from "mongoose";

export interface IWishlistItem extends Document {
  userId: Types.ObjectId;
  productId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const wishlistItemSchema = new Schema<IWishlistItem>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    productId: { type: Schema.Types.ObjectId, ref: "Product", required: true, index: true },
  },
  {
    collection: "wishlistitems",
    timestamps: true,
  }
);

wishlistItemSchema.index({ userId: 1, productId: 1 }, { unique: true });
wishlistItemSchema.index({ userId: 1, createdAt: -1 });

export const WishlistItemModel: Model<IWishlistItem> =
  (mongoose.models.WishlistItem as Model<IWishlistItem>) ||
  mongoose.model<IWishlistItem>("WishlistItem", wishlistItemSchema);
