import mongoose, { Schema, Types, type Document, type Model } from "mongoose";

export type ProductStatus = "pending" | "approved" | "rejected" | "archived";

export interface IProduct extends Document {
  title: string;
  slug: string;
  categoryId: Types.ObjectId;
  categoryName: string;
  sellerId: Types.ObjectId;
  sellerName: string;
  shortDescription: string;
  fullDescription: string;
  thumbnailUrl: string;
  previewImages: string[];
  fileStorageKey: string;
  fileName: string;
  fileType: string;
  fileSizeBytes: number;
  fileSizeLabel: string;
  regularPrice: number;
  discountPrice?: number | null;
  effectivePrice: number;
  tags: string[];
  status: ProductStatus;
  rejectionReason: string;
  totalSales: number;
  averageRating: number;
  reviewCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const productSchema = new Schema<IProduct>(
  {
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    categoryId: { type: Schema.Types.ObjectId, ref: "Category", required: true, index: true },
    categoryName: { type: String, required: true, trim: true },
    sellerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    sellerName: { type: String, required: true, trim: true },
    shortDescription: { type: String, required: true, trim: true, maxlength: 320 },
    fullDescription: { type: String, required: true, trim: true },
    thumbnailUrl: { type: String, required: true, trim: true },
    previewImages: { type: [String], default: [] },
    fileStorageKey: { type: String, required: true, select: false },
    fileName: { type: String, required: true, trim: true },
    fileType: { type: String, required: true, uppercase: true, trim: true, index: true },
    fileSizeBytes: { type: Number, required: true, min: 1 },
    fileSizeLabel: { type: String, required: true, trim: true },
    regularPrice: { type: Number, required: true, min: 0 },
    discountPrice: { type: Number, default: null, min: 0 },
    effectivePrice: { type: Number, required: true, min: 0, index: true },
    tags: { type: [String], default: [], index: true },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected", "archived"],
      default: "pending",
      index: true,
    },
    rejectionReason: { type: String, default: "", trim: true },
    totalSales: { type: Number, default: 0, min: 0, index: true },
    averageRating: { type: Number, default: 0, min: 0, max: 5, index: true },
    reviewCount: { type: Number, default: 0, min: 0 },
  },
  {
    collection: "products",
    timestamps: true,
  }
);

productSchema.index({ title: "text", shortDescription: "text", fullDescription: "text", tags: "text" });
productSchema.index({ status: 1, categoryId: 1, effectivePrice: 1 });
productSchema.index({ status: 1, totalSales: -1 });
productSchema.index({ status: 1, createdAt: -1 });
productSchema.index({ sellerId: 1, status: 1, createdAt: -1 });

export const ProductModel: Model<IProduct> =
  (mongoose.models.Product as Model<IProduct>) ||
  mongoose.model<IProduct>("Product", productSchema);
