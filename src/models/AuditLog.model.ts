import mongoose, { Schema, Types, type Document, type Model } from "mongoose";

export type AuditTargetType =
  | "user"
  | "seller_application"
  | "product"
  | "review"
  | "order";

export interface IAuditLog extends Document {
  actorId: Types.ObjectId;
  actorEmail: string;
  actorName: string;
  action: string;
  targetType: AuditTargetType;
  targetId: string;
  targetLabel: string;
  summary: string;
  metadata?: Record<string, unknown>;
  ipAddress: string;
  userAgent: string;
  createdAt: Date;
  updatedAt: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    actorId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    actorEmail: { type: String, required: true, lowercase: true, trim: true },
    actorName: { type: String, required: true, trim: true },
    action: { type: String, required: true, trim: true, index: true },
    targetType: {
      type: String,
      enum: ["user", "seller_application", "product", "review", "order"],
      required: true,
      index: true,
    },
    targetId: { type: String, required: true, trim: true },
    targetLabel: { type: String, default: "", trim: true },
    summary: { type: String, required: true, trim: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
    ipAddress: { type: String, default: "", trim: true },
    userAgent: { type: String, default: "", trim: true },
  },
  {
    collection: "auditlogs",
    timestamps: true,
  }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });

export const AuditLogModel: Model<IAuditLog> =
  (mongoose.models.AuditLog as Model<IAuditLog>) ||
  mongoose.model<IAuditLog>("AuditLog", auditLogSchema);
