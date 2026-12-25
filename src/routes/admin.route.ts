import { Router, type NextFunction, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { auditAdminAction } from "../lib/auditLog.js";
import { buildOrdersCsv } from "../lib/csv.js";
import { recalculateProductRating } from "../lib/rating.js";
import { getPrivateStorage } from "../lib/storage.js";
import { AppError } from "../middlewares/errorHandler.js";
import { verifyAdmin, verifyToken } from "../middlewares/auth.middleware.js";
import { AuditLogModel } from "../models/AuditLog.model.js";
import { OrderModel } from "../models/Order.model.js";
import { PaymentModel } from "../models/Payment.model.js";
import { ProductModel } from "../models/Product.model.js";
import { ReviewModel } from "../models/Review.model.js";
import { UserModel } from "../models/User.model.js";

const adminRouter = Router();

adminRouter.use(verifyToken, verifyAdmin);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 1. User Management
adminRouter.get("/users", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const role = typeof req.query.role === "string" ? req.query.role.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";

    const filter: Record<string, unknown> = {};
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ name: regex }, { email: regex }];
    }
    if (role && role !== "all") filter.role = role;
    if (status && status !== "all") filter.accountStatus = status;

    const users = await UserModel.find(filter)
      .select("name email image role accountStatus phone storeName sellerApplication createdAt")
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({ success: true, data: users });
  } catch (error) {
    next(error);
  }
});

const changeRoleSchema = z.object({
  role: z.enum(["buyer", "seller", "admin"]),
});

adminRouter.patch("/users/:id/role", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const targetId = String(req.params.id);
    if (!Types.ObjectId.isValid(targetId)) {
      throw new AppError("Invalid user ID.", 400);
    }

    const parsed = changeRoleSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError("Role must be buyer, seller, or admin.", 400);
    }

    const user = await UserModel.findById(targetId);
    if (!user) {
      throw new AppError("User not found.", 404);
    }

    if (user.role === "admin" && parsed.data.role !== "admin") {
      const activeAdmins = await UserModel.countDocuments({
        role: "admin",
        accountStatus: "active",
      });
      if (activeAdmins <= 1) {
        throw new AppError("Cannot demote the only active Admin account.", 400);
      }
    }

    const previousRole = user.role;
    user.role = parsed.data.role;
    await user.save();

    await auditAdminAction(req, {
      action: "user.role_changed",
      targetType: "user",
      targetId: String(user._id),
      targetLabel: user.email,
      summary: `Changed role for ${user.email} from ${previousRole} to ${user.role}.`,
      metadata: { previousRole, newRole: user.role },
    });

    res.status(200).json({
      success: true,
      message: `User role updated to ${user.role}.`,
      data: user,
    });
  } catch (error) {
    next(error);
  }
});

const changeStatusSchema = z.object({
  accountStatus: z.enum(["active", "blocked"]),
});

adminRouter.patch("/users/:id/status", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const targetId = String(req.params.id);
    if (!Types.ObjectId.isValid(targetId)) {
      throw new AppError("Invalid user ID.", 400);
    }

    const parsed = changeStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError("Account status must be active or blocked.", 400);
    }

    const user = await UserModel.findById(targetId);
    if (!user) {
      throw new AppError("User not found.", 404);
    }

    if (user.role === "admin" && parsed.data.accountStatus === "blocked") {
      const activeAdmins = await UserModel.countDocuments({
        role: "admin",
        accountStatus: "active",
      });
      if (activeAdmins <= 1) {
        throw new AppError("Cannot block the only active Admin account.", 400);
      }
    }

    const previousStatus = user.accountStatus;
    user.accountStatus = parsed.data.accountStatus;
    await user.save();

    await auditAdminAction(req, {
      action: "user.status_changed",
      targetType: "user",
      targetId: String(user._id),
      targetLabel: user.email,
      summary:
        user.accountStatus === "blocked"
          ? `Blocked account for ${user.email}.`
          : `Unblocked account for ${user.email}.`,
      metadata: { previousStatus, newStatus: user.accountStatus },
    });

    res.status(200).json({
      success: true,
      message:
        user.accountStatus === "blocked"
          ? "User account blocked."
          : "User account unblocked.",
      data: user,
    });
  } catch (error) {
    next(error);
  }
});

// 2. Seller Applications
adminRouter.get("/seller-applications", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const filter: Record<string, unknown> = {
      "sellerApplication.status":
        status && status !== "all" ? status : { $in: ["pending", "approved", "rejected"] },
    };

    const applicants = await UserModel.find(filter)
      .select("name email image role accountStatus sellerApplication createdAt")
      .sort({ "sellerApplication.submittedAt": -1 })
      .lean();

    res.status(200).json({ success: true, data: applicants });
  } catch (error) {
    next(error);
  }
});

const reviewApplicationSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  rejectionReason: z.string().trim().optional().default(""),
});

adminRouter.patch(
  "/seller-applications/:userId",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = String(req.params.userId);
      if (!Types.ObjectId.isValid(userId)) {
        throw new AppError("Invalid user ID.", 400);
      }

      const parsed = reviewApplicationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError("Decision must be approved or rejected.", 400);
      }

      if (parsed.data.decision === "rejected" && parsed.data.rejectionReason.length < 5) {
        throw new AppError("Rejection reason is required (at least 5 characters).", 400);
      }

      const user = await UserModel.findById(userId);
      if (!user || !user.sellerApplication || user.sellerApplication.status === "none") {
        throw new AppError("Seller application not found.", 404);
      }

      user.sellerApplication.status = parsed.data.decision;
      user.sellerApplication.reviewedAt = new Date();
      user.sellerApplication.reviewedBy = req.user!.email;

      if (parsed.data.decision === "approved") {
        user.role = "seller";
        user.storeName = user.sellerApplication.storeName;
        user.storeDescription = user.sellerApplication.storeDescription;
        user.sellerApplication.rejectionReason = "";
      } else {
        user.sellerApplication.rejectionReason = parsed.data.rejectionReason;
      }

      await user.save();

      await auditAdminAction(req, {
        action: `seller_application.${parsed.data.decision}`,
        targetType: "seller_application",
        targetId: String(user._id),
        targetLabel: user.email,
        summary: `${parsed.data.decision === "approved" ? "Approved" : "Rejected"} seller application for ${user.email} (${user.sellerApplication.storeName}).`,
        metadata: {
          decision: parsed.data.decision,
          storeName: user.sellerApplication.storeName,
          ...(parsed.data.decision === "rejected"
            ? { rejectionReason: parsed.data.rejectionReason }
            : {}),
        },
      });

      res.status(200).json({
        success: true,
        message: `Seller application ${parsed.data.decision}.`,
        data: user,
      });
    } catch (error) {
      next(error);
    }
  }
);

// 3. Product Management
adminRouter.get("/products", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";

    const filter: Record<string, unknown> = {};
    if (status && status !== "all") filter.status = status;
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ title: regex }, { sellerName: regex }, { categoryName: regex }];
    }

    const products = await ProductModel.find(filter)
      .select("-fileStorageKey")
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({ success: true, data: products });
  } catch (error) {
    next(error);
  }
});

const productModerationSchema = z.object({
  status: z.enum(["approved", "rejected", "archived"]),
  rejectionReason: z.string().trim().optional().default(""),
});

adminRouter.patch("/products/:id/status", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const productId = String(req.params.id);
    if (!Types.ObjectId.isValid(productId)) {
      throw new AppError("Invalid product ID.", 400);
    }

    const parsed = productModerationSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError("Status must be approved, rejected, or archived.", 400);
    }

    if (parsed.data.status === "rejected" && parsed.data.rejectionReason.length < 5) {
      throw new AppError("Rejection reason is required when rejecting a product.", 400);
    }

    const product = await ProductModel.findById(productId).select("-fileStorageKey");
    if (!product) {
      throw new AppError("Product not found.", 404);
    }

    const previousStatus = product.status;
    product.status = parsed.data.status;
    product.rejectionReason =
      parsed.data.status === "rejected" ? parsed.data.rejectionReason : "";
    await product.save();

    await auditAdminAction(req, {
      action: "product.status_changed",
      targetType: "product",
      targetId: String(product._id),
      targetLabel: product.title,
      summary: `Changed product "${product.title}" status from ${previousStatus} to ${product.status}.`,
      metadata: {
        previousStatus,
        newStatus: product.status,
        ...(product.status === "rejected"
          ? { rejectionReason: parsed.data.rejectionReason }
          : {}),
      },
    });

    res.status(200).json({
      success: true,
      message: `Product marked as ${product.status}.`,
      data: product,
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.delete("/products/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const productId = String(req.params.id);
    if (!Types.ObjectId.isValid(productId)) {
      throw new AppError("Invalid product ID.", 400);
    }

    const product = await ProductModel.findById(productId).select("+fileStorageKey");
    if (!product) {
      throw new AppError("Product not found.", 404);
    }

    const hasPaidOrders = await OrderModel.exists({
      paymentStatus: "paid",
      "items.productId": product._id,
    });
    if (hasPaidOrders) {
      product.status = "archived";
      await product.save();
      await auditAdminAction(req, {
        action: "product.archived",
        targetType: "product",
        targetId: String(product._id),
        targetLabel: product.title,
        summary: `Archived product "${product.title}" instead of deleting it because paid orders exist.`,
        metadata: { reason: "paid_orders" },
      });
      res.status(200).json({
        success: true,
        message: "Product has paid orders, so it was archived instead of permanently deleted.",
      });
      return;
    }

    const deletedTitle = product.title;
    if (product.fileStorageKey) {
      await getPrivateStorage().deleteFile(product.fileStorageKey);
    }
    await product.deleteOne();

    await auditAdminAction(req, {
      action: "product.deleted",
      targetType: "product",
      targetId: productId,
      targetLabel: deletedTitle,
      summary: `Permanently deleted product "${deletedTitle}".`,
      metadata: { status: product.status },
    });

    res.status(200).json({
      success: true,
      message: "Product permanently deleted.",
    });
  } catch (error) {
    next(error);
  }
});

// 4. Admin Audit Trail (read-only)
export const DEFAULT_ADMIN_AUDIT_PAGE_SIZE = 20;
export const MAX_ADMIN_AUDIT_PAGE_SIZE = 100;

export function parseAdminAuditPagination(query: Record<string, unknown>) {
  const page = parsePositiveIntegerQuery(query.page, "page") ?? 1;
  const rawLimit =
    parsePositiveIntegerQuery(query.limit, "limit") ?? DEFAULT_ADMIN_AUDIT_PAGE_SIZE;
  const limit = Math.min(rawLimit, MAX_ADMIN_AUDIT_PAGE_SIZE);
  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

export async function handleGetAdminAuditLogs(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const action = typeof req.query.action === "string" ? req.query.action.trim() : "";
    const targetType =
      typeof req.query.targetType === "string" ? req.query.targetType.trim() : "";
    const { page, limit, skip } = parseAdminAuditPagination(
      req.query as Record<string, unknown>
    );

    const filter: Record<string, unknown> = {};
    if (action && action !== "all") filter.action = action;
    if (targetType && targetType !== "all") filter.targetType = targetType;
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [
        { actorEmail: regex },
        { actorName: regex },
        { targetLabel: regex },
        { targetId: regex },
        { summary: regex },
      ];
    }

    const [logs, totalCount] = await Promise.all([
      AuditLogModel.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      AuditLogModel.countDocuments(filter),
    ]);

    res.status(200).json({
      success: true,
      data: logs,
      pagination: buildPaginationMeta(totalCount, page, limit),
    });
  } catch (error) {
    next(error);
  }
}

adminRouter.get("/audit-logs", handleGetAdminAuditLogs);

// 5. Order Management (Read-only audit; Admins cannot manually mark unverified orders paid)
export const DEFAULT_ADMIN_ORDERS_PAGE_SIZE = 10;
export const MAX_ADMIN_ORDERS_PAGE_SIZE = 50;

function parsePositiveIntegerQuery(raw: unknown, fieldName: string): number | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  const str = typeof raw === "string" ? raw.trim() : String(raw).trim();
  if (str === "") {
    return null;
  }
  if (!/^\d+$/.test(str)) {
    throw new AppError(`${fieldName} must be a positive integer.`, 400);
  }
  const parsed = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new AppError(`${fieldName} must be a positive integer.`, 400);
  }
  return parsed;
}

export function parseAdminOrdersPagination(query: Record<string, unknown>) {
  const page = parsePositiveIntegerQuery(query.page, "page") ?? 1;
  const rawLimit =
    parsePositiveIntegerQuery(query.limit, "limit") ?? DEFAULT_ADMIN_ORDERS_PAGE_SIZE;
  const limit = Math.min(rawLimit, MAX_ADMIN_ORDERS_PAGE_SIZE);

  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

export function buildPaginationMeta(
  totalCount: number,
  page: number,
  limit: number
) {
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  return {
    totalCount,
    currentPage: page,
    totalPages,
    pageSize: limit,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
}

export const MAX_ADMIN_ORDER_EXPORT_ROWS = 5000;

export function buildAdminOrdersFilter(query: Record<string, unknown>): Record<string, unknown> {
  const search = typeof query.search === "string" ? query.search.trim() : "";
  const status = typeof query.status === "string" ? query.status.trim() : "";

  const filter: Record<string, unknown> = {};
  if (status && status !== "all") {
    filter.paymentStatus = status;
  }
  if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ orderNumber: regex }, { buyerEmail: regex }, { buyerName: regex }];
  }
  return filter;
}

export async function handleGetAdminOrders(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { page, limit, skip } = parseAdminOrdersPagination(
      req.query as Record<string, unknown>
    );
    const filter = buildAdminOrdersFilter(req.query as Record<string, unknown>);

    const [orders, totalCount] = await Promise.all([
      OrderModel.find(filter)
        .populate("paymentId", "transactionId gateway status validatedAt")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      OrderModel.countDocuments(filter),
    ]);

    res.status(200).json({
      success: true,
      data: orders,
      pagination: buildPaginationMeta(totalCount, page, limit),
    });
  } catch (error) {
    next(error);
  }
}

adminRouter.get("/orders", handleGetAdminOrders);

export async function handleExportAdminOrders(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const filter = buildAdminOrdersFilter(req.query as Record<string, unknown>);
    const orders = await OrderModel.find(filter)
      .select(
        "orderNumber createdAt buyerName buyerEmail paymentStatus orderStatus items subtotal discountAmount totalAmount currency"
      )
      .sort({ createdAt: -1 })
      .limit(MAX_ADMIN_ORDER_EXPORT_ROWS + 1)
      .lean();

    if (orders.length > MAX_ADMIN_ORDER_EXPORT_ROWS) {
      throw new AppError(
        `Export is limited to the ${MAX_ADMIN_ORDER_EXPORT_ROWS} most recent matching orders. Narrow the filters and try again.`,
        400
      );
    }

    const csv = buildOrdersCsv(
      orders.map((order) => ({
        orderNumber: order.orderNumber,
        createdAt: order.createdAt,
        buyerName: order.buyerName,
        buyerEmail: order.buyerEmail,
        paymentStatus: order.paymentStatus,
        orderStatus: order.orderStatus,
        itemCount: order.items.reduce((sum, item) => sum + (item.quantity || 0), 0),
        items: order.items.map((item) => item.title).join("; "),
        subtotal: Number(order.subtotal || 0),
        discountAmount: Number(order.discountAmount || 0),
        totalAmount: Number(order.totalAmount || 0),
        currency: (order.currency || "usd").toUpperCase(),
      }))
    );

    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    await auditAdminAction(req, {
      action: "orders.exported",
      targetType: "order",
      targetId: "orders",
      targetLabel: `${orders.length} ${orders.length === 1 ? "order" : "orders"}`,
      summary: `Exported ${orders.length} matching orders to CSV.`,
      metadata: {
        rowCount: orders.length,
        status: status && status !== "all" ? status : "all",
        ...(search ? { search } : {}),
      },
    });

    const fileName = `pixelmart-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(200).send(csv);
  } catch (error) {
    next(error);
  }
}

adminRouter.get("/orders/export", handleExportAdminOrders);

// 5. Payment Management
adminRouter.get("/payments", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";

    const filter: Record<string, unknown> = {};
    if (status && status !== "all") {
      filter.status = status;
    }
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ transactionId: regex }, { orderNumber: regex }, { buyerEmail: regex }];
    }

    const payments = await PaymentModel.find(filter).sort({ createdAt: -1 }).lean();
    res.status(200).json({ success: true, data: payments });
  } catch (error) {
    next(error);
  }
});

// 6. Review Management
adminRouter.get("/reviews", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const reviews = await ReviewModel.find({}).sort({ createdAt: -1 }).lean();
    res.status(200).json({ success: true, data: reviews });
  } catch (error) {
    next(error);
  }
});

const moderateReviewSchema = z.object({
  moderationReason: z
    .string()
    .trim()
    .min(5, "Moderation reason is required (at least 5 characters)."),
});

adminRouter.patch(
  "/reviews/:id/remove",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const reviewId = String(req.params.id);
      if (!Types.ObjectId.isValid(reviewId)) {
        throw new AppError("Invalid review ID.", 400);
      }

      const parsed = moderateReviewSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(
          parsed.error.issues[0]?.message ?? "Moderation reason is required.",
          400
        );
      }

      const review = await ReviewModel.findById(reviewId);
      if (!review) {
        throw new AppError("Review not found.", 404);
      }

      review.isRemoved = true;
      review.moderationReason = parsed.data.moderationReason;
      review.moderatedBy = req.user!.email;
      review.moderatedAt = new Date();
      await review.save();

      await recalculateProductRating(review.productId);

      await auditAdminAction(req, {
        action: "review.removed",
        targetType: "review",
        targetId: String(review._id),
        targetLabel: review.productTitle,
        summary: `Removed review by ${review.buyerName} on "${review.productTitle}".`,
        metadata: {
          productId: String(review.productId),
          buyerName: review.buyerName,
          rating: review.rating,
          moderationReason: parsed.data.moderationReason,
        },
      });

      res.status(200).json({
        success: true,
        message: "Review removed by moderation.",
        data: review,
      });
    } catch (error) {
      next(error);
    }
  }
);

export default adminRouter;
