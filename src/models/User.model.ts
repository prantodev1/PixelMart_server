import mongoose, { Schema, type Document, type Model } from "mongoose";

export type UserRole = "buyer" | "seller" | "admin";
export type AccountStatus = "active" | "blocked";
export type SellerApplicationStatus = "none" | "pending" | "approved" | "rejected";

export interface SellerApplicationSubdoc {
  status: SellerApplicationStatus;
  storeName: string;
  storeDescription: string;
  portfolioUrl?: string;
  expertise?: string;
  rejectionReason?: string;
  submittedAt?: Date;
  reviewedAt?: Date;
  reviewedBy?: string;
}

export interface IUser extends Document {
  name: string;
  email: string;
  emailVerified: boolean;
  image?: string;
  role: UserRole;
  accountStatus: AccountStatus;
  phone: string;
  billingAddress?: string;
  bio: string;
  storeName: string;
  storeDescription: string;
  sellerApplication: SellerApplicationSubdoc;
  createdAt: Date;
  updatedAt: Date;
}

const sellerApplicationSchema = new Schema<SellerApplicationSubdoc>(
  {
    status: {
      type: String,
      enum: ["none", "pending", "approved", "rejected"],
      default: "none",
    },
    storeName: { type: String, default: "", trim: true },
    storeDescription: { type: String, default: "", trim: true },
    portfolioUrl: { type: String, default: "", trim: true },
    expertise: { type: String, default: "", trim: true },
    rejectionReason: { type: String, default: "", trim: true },
    submittedAt: { type: Date },
    reviewedAt: { type: Date },
    reviewedBy: { type: String },
  },
  { _id: false }
);

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    emailVerified: { type: Boolean, default: false },
    image: { type: String, default: "" },
    role: {
      type: String,
      enum: ["buyer", "seller", "admin"],
      default: "buyer",
      index: true,
    },
    accountStatus: {
      type: String,
      enum: ["active", "blocked"],
      default: "active",
      index: true,
    },
    phone: { type: String, default: "", trim: true },
    billingAddress: { type: String, default: "", trim: true },
    bio: { type: String, default: "", trim: true },
    storeName: { type: String, default: "", trim: true },
    storeDescription: { type: String, default: "", trim: true },
    sellerApplication: {
      type: sellerApplicationSchema,
      default: () => ({ status: "none", storeName: "", storeDescription: "" }),
    },
  },
  {
    collection: "users",
    timestamps: true,
  }
);

userSchema.index({ email: 1 }, { unique: true, name: "users_email_uidx" });
userSchema.index({ "sellerApplication.status": 1, createdAt: -1 });
userSchema.index({ role: 1, accountStatus: 1 });

export const UserModel: Model<IUser> =
  (mongoose.models.User as Model<IUser>) || mongoose.model<IUser>("User", userSchema);
