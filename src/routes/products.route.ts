import path from "node:path";
import crypto from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { Types, type SortOrder } from "mongoose";
import { z } from "zod";
import { cleanupUploadedTempFile, getPrivateStorage, persistAssetWithRollback } from "../lib/storage.js";
import { evaluateReviewEligibility, type ReviewSummaryForViewer } from "../lib/reviewEligibility.js";
import { formatFileSize, uploadDigitalAsset } from "../lib/upload.js";
import { AppError } from "../middlewares/errorHandler.js";
import { optionalAuth, verifySeller, verifyToken } from "../middlewares/auth.middleware.js";
import { CategoryModel } from "../models/Category.model.js";
import { OrderModel } from "../models/Order.model.js";
import { ProductModel } from "../models/Product.model.js";
import { ReviewModel } from "../models/Review.model.js";
import { UserModel } from "../models/User.model.js";

const productsRouter = Router();
export const sellerProductsRouter = Router();

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makeSlug(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 60);
  return `${base}-${crypto.randomUUID().slice(0, 6)}`;
}

const previewImageUrlSchema = z
  .string()
  .trim()
  .url("Preview image must be a valid URL.");

function normalizePreviewImagesInput(value: unknown): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? item.trim() : item));
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return [];
    }
    if (trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((item) =>
            typeof item === "string" ? item.trim() : item
          );
        }
      } catch {
        // Fall back to delimiter parsing below.
      }
    }
    return trimmed
      .split(/\n|,/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return value;
}

const optionalDiscountPriceSchema = z.preprocess(
  (value) => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value === "string" && value.trim() === "") return null;
    return value;
  },
  z
    .union([
      z.null(),
      z.coerce
        .number()
        .refine(Number.isFinite, "Discount price must be a valid number.")
        .min(0, "Discount price cannot be negative."),
    ])
    .optional()
);

export const createProductSchema = z.object({
  title: z.string().trim().min(3, "Product name must be at least 3 characters.").max(120),
  categoryId: z.string().trim().min(1, "Category is required."),
  shortDescription: z.string().trim().min(10, "Short description must be at least 10 characters.").max(320),
  fullDescription: z.string().trim().min(20, "Full description must be at least 20 characters.").max(8000),
  thumbnailUrl: z.string().trim().url("Thumbnail must be a valid image URL."),
  previewImages: z.preprocess(
    normalizePreviewImagesInput,
    z.array(previewImageUrlSchema).optional()
  ),
  regularPrice: z.coerce.number().min(1, "Regular price must be at least $1."),
  discountPrice: optionalDiscountPriceSchema,
  tags: z.union([z.array(z.string()), z.string()]).optional(),
});

function normalizeArrayInput(value: string | string[] | undefined): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map((item) => item.trim()).filter(Boolean);
  }
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      // Fallback to comma-separated parsing
    }
  }
  return trimmed
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

// Public: Featured 6 approved products (using MongoDB .limit(6))
productsRouter.get("/featured", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const products = await ProductModel.find({ status: "approved" })
      .select("-fileStorageKey")
      .sort({ createdAt: -1 })
      .limit(6)
      .lean();

    res.status(200).json({ success: true, data: products });
  } catch (error) {
    next(error);
  }
});

// Public: Trending approved products by totalSales
productsRouter.get("/trending", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const products = await ProductModel.find({ status: "approved" })
      .select("-fileStorageKey")
      .sort({ totalSales: -1, averageRating: -1, createdAt: -1 })
      .limit(6)
      .lean();

    res.status(200).json({ success: true, data: products });
  } catch (error) {
    next(error);
  }
});

export function parseProductFilterParams(query: Record<string, unknown>) {
  const search = typeof query.search === "string" ? query.search.trim() : "";
  const category = typeof query.category === "string" ? query.category.trim() : "";
  const fileType =
    typeof query.fileType === "string" ? query.fileType.trim().toUpperCase() : "";

  const rawMinPrice =
    typeof query.minPrice === "string" ? query.minPrice.trim() : "";
  const rawMaxPrice =
    typeof query.maxPrice === "string" ? query.maxPrice.trim() : "";
  const rawRating = typeof query.rating === "string" ? query.rating.trim() : "";

  let minPrice: number | null = null;
  let maxPrice: number | null = null;
  let minRating: number | null = null;

  if (rawMinPrice !== "") {
    const parsedMin = Number(rawMinPrice);
    if (!Number.isFinite(parsedMin) || parsedMin < 0) {
      throw new AppError("minPrice must be a non-negative number.", 400);
    }
    minPrice = parsedMin;
  }

  if (rawMaxPrice !== "") {
    const parsedMax = Number(rawMaxPrice);
    if (!Number.isFinite(parsedMax) || parsedMax < 0) {
      throw new AppError("maxPrice must be a non-negative number.", 400);
    }
    maxPrice = parsedMax;
  }

  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    throw new AppError("minPrice cannot be greater than maxPrice.", 400);
  }

  if (rawRating !== "") {
    const parsedRating = Number(rawRating);
    if (!Number.isFinite(parsedRating) || parsedRating < 0 || parsedRating > 5) {
      throw new AppError("rating filter must be between 0 and 5.", 400);
    }
    minRating = parsedRating;
  }

  const sortParam = typeof query.sort === "string" ? query.sort : "recent";
  const page = Math.max(1, Number.parseInt(String(query.page ?? "1"), 10) || 1);
  const limit = Math.min(
    48,
    Math.max(1, Number.parseInt(String(query.limit ?? "9"), 10) || 9)
  );

  return {
    search,
    category,
    fileType,
    minPrice,
    maxPrice,
    minRating,
    sortParam,
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

// Public: Search, Filter, Sort, and Pagination (Challenge 1 & Challenge 2)
productsRouter.get("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      search,
      category,
      fileType,
      minPrice,
      maxPrice,
      minRating,
      sortParam,
      page,
      limit,
      skip,
    } = parseProductFilterParams(req.query as Record<string, unknown>);

    const filter: Record<string, unknown> = { status: "approved" };

    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [
        { title: regex },
        { shortDescription: regex },
        { fullDescription: regex },
        { tags: regex },
        { categoryName: regex },
        { sellerName: regex },
        { fileType: regex },
      ];
    }

    if (category && category !== "all") {
      if (Types.ObjectId.isValid(category)) {
        filter.categoryId = new Types.ObjectId(category);
      } else {
        const catDoc = await CategoryModel.findOne({
          $or: [{ slug: category.toLowerCase() }, { name: new RegExp(`^${escapeRegex(category)}$`, "i") }],
        }).lean();
        if (catDoc) {
          filter.categoryId = catDoc._id;
        } else {
          filter.categoryName = new RegExp(`^${escapeRegex(category)}$`, "i");
        }
      }
    }

    if (fileType && fileType !== "ALL") {
      filter.fileType = fileType;
    }

    if (minPrice !== null || maxPrice !== null) {
      const priceRange: Record<string, number> = {};
      if (minPrice !== null) priceRange.$gte = minPrice;
      if (maxPrice !== null) priceRange.$lte = maxPrice;
      filter.effectivePrice = priceRange;
    }

    if (minRating !== null && minRating > 0) {
      filter.averageRating = { $gte: minRating };
    }

    let sortSpec: Record<string, SortOrder> = { createdAt: -1 };
    switch (sortParam) {
      case "price_asc":
        sortSpec = { effectivePrice: 1, createdAt: -1 };
        break;
      case "price_desc":
        sortSpec = { effectivePrice: -1, createdAt: -1 };
        break;
      case "best_selling":
        sortSpec = { totalSales: -1, averageRating: -1, createdAt: -1 };
        break;
      case "recent":
      default:
        sortSpec = { createdAt: -1 };
        break;
    }

    const [products, totalCount, availableFileTypes] = await Promise.all([
      ProductModel.find(filter)
        .select("-fileStorageKey")
        .sort(sortSpec)
        .skip(skip)
        .limit(limit)
        .lean(),
      ProductModel.countDocuments(filter),
      ProductModel.distinct("fileType", { status: "approved" }),
    ]);

    const totalPages = Math.max(1, Math.ceil(totalCount / limit));

    res.status(200).json({
      success: true,
      data: products,
      pagination: {
        totalCount,
        currentPage: page,
        totalPages,
        pageSize: limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      meta: {
        fileTypes: availableFileTypes.sort(),
      },
    });
  } catch (error) {
    next(error);
  }
});

// Public: Product Details + verified reviews + purchase eligibility
productsRouter.get("/:id", optionalAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const idOrSlug = String(req.params.id);
    const query = Types.ObjectId.isValid(idOrSlug)
      ? { _id: idOrSlug }
      : { slug: idOrSlug.toLowerCase() };

    const product = await ProductModel.findOne(query).select("-fileStorageKey").lean();
    if (!product) {
      throw new AppError("Product not found.", 404);
    }

    const isOwnerOrAdmin =
      req.user &&
      (req.user.role === "admin" || String(product.sellerId) === req.user.id);

    if (product.status !== "approved" && !isOwnerOrAdmin) {
      throw new AppError("Product not found.", 404);
    }

    const [reviews, seller] = await Promise.all([
      ReviewModel.find({ productId: product._id, isRemoved: false })
        .select("_id productId productTitle sellerId buyerName buyerImage rating comment isRemoved createdAt updatedAt")
        .sort({ createdAt: -1 })
        .lean(),
      UserModel.findById(product.sellerId)
        .select("name storeName storeDescription image bio")
        .lean(),
    ]);

    let hasPurchased = false;
    let paidOrderId: string | null = null;
    let existingReviewSummary: ReviewSummaryForViewer | null = null;

    if (req.user) {
      const [paidOrder, existingReview] = await Promise.all([
        OrderModel.findOne({
          buyerId: req.user.id,
          paymentStatus: "paid",
          "items.productId": product._id,
        })
          .select("_id")
          .lean(),
        ReviewModel.findOne({
          productId: product._id,
          buyerId: req.user.id,
        })
          .select("_id rating comment isRemoved moderationReason")
          .lean(),
      ]);

      hasPurchased = Boolean(paidOrder);
      paidOrderId = paidOrder ? String(paidOrder._id) : null;
      if (existingReview) {
        existingReviewSummary = {
          _id: String(existingReview._id),
          rating: existingReview.rating,
          comment: existingReview.comment,
          isRemoved: existingReview.isRemoved,
          moderationReason: existingReview.moderationReason,
        };
      }
    }

    const eligibility = evaluateReviewEligibility({
      viewerId: req.user?.id,
      viewerRole: req.user?.role,
      sellerId: String(product.sellerId),
      hasPaidPurchase: hasPurchased,
      productExists: true,
      existingReview: existingReviewSummary,
    });

    res.status(200).json({
      success: true,
      data: {
        product,
        seller,
        reviews,
        viewerContext: {
          hasPurchased,
          paidOrderId,
          hasReviewed: eligibility.hasReviewed,
          canReview: eligibility.canReview,
          canEditReview: eligibility.canEditReview,
          existingReview: eligibility.existingReview,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

// Seller: list own products
sellerProductsRouter.get(
  "/",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const status = typeof req.query.status === "string" ? req.query.status : "";
      const filter: Record<string, unknown> = { sellerId: req.user!.id };
      if (status && status !== "all") {
        filter.status = status;
      }

      const products = await ProductModel.find(filter)
        .select("-fileStorageKey")
        .sort({ createdAt: -1 })
        .lean();

      res.status(200).json({ success: true, data: products });
    } catch (error) {
      next(error);
    }
  }
);

// Seller: create product (saved with Pending status + private file)
sellerProductsRouter.post(
  "/",
  verifyToken,
  verifySeller,
  uploadDigitalAsset.single("digitalFile"),
  async (req: Request, res: Response, next: NextFunction) => {
    let productPersisted = false;
    try {
      if (!req.file) {
        throw new AppError("Digital product file is required.", 400);
      }
      if (!req.file.size || req.file.size <= 0) {
        throw new AppError("Selected digital product file is empty.", 400);
      }

      const parsed = createProductSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(parsed.error.issues[0]?.message ?? "Invalid product fields.", 400);
      }

      const {
        title,
        categoryId,
        shortDescription,
        fullDescription,
        thumbnailUrl,
        regularPrice,
      } = parsed.data;

      const discountPrice = parsed.data.discountPrice ?? null;

      if (discountPrice !== null && (discountPrice <= 0 || discountPrice >= regularPrice)) {
        throw new AppError("Discount price must be greater than $0 and less than regular price.", 400);
      }

      if (!Types.ObjectId.isValid(categoryId)) {
        throw new AppError("Invalid category selected.", 400);
      }

      const category = await CategoryModel.findOne({ _id: categoryId, isActive: true }).lean();
      if (!category) {
        throw new AppError("Selected category is invalid or inactive.", 400);
      }

      const seller = await UserModel.findById(req.user!.id).select("name storeName").lean();
      const previewImages = normalizeArrayInput(parsed.data.previewImages);
      const tags = normalizeArrayInput(parsed.data.tags).slice(0, 12);
      const fileExt = path.extname(req.file.originalname).replace(".", "").toUpperCase() || "FILE";
      const effectivePrice = discountPrice !== null ? discountPrice : regularPrice;
      const uploadedFile = req.file;
      const storage = getPrivateStorage();

      const created = await persistAssetWithRollback({
        storage,
        storageKey: uploadedFile.filename,
        tempFilePath: uploadedFile.path,
        contentType: uploadedFile.mimetype,
        persistFn: () =>
          ProductModel.create({
            title,
            slug: makeSlug(title),
            categoryId: category._id,
            categoryName: category.name,
            sellerId: req.user!.id,
            sellerName: seller?.storeName || seller?.name || req.user!.name,
            shortDescription,
            fullDescription,
            thumbnailUrl,
            previewImages: previewImages.length > 0 ? previewImages : [thumbnailUrl],
            fileStorageKey: uploadedFile.filename,
            fileName: uploadedFile.originalname,
            fileType: fileExt,
            fileSizeBytes: uploadedFile.size,
            fileSizeLabel: formatFileSize(uploadedFile.size),
            regularPrice,
            discountPrice,
            effectivePrice,
            tags,
            status: "pending",
            rejectionReason: "",
          }),
      });
      productPersisted = true;

      const safeProduct = created.toObject();
      delete (safeProduct as { fileStorageKey?: string }).fileStorageKey;

      res.status(201).json({
        success: true,
        message: "Product submitted and awaiting Admin approval.",
        data: safeProduct,
      });
    } catch (error) {
      await cleanupUploadedTempFile(req.file?.path, productPersisted);
      next(error);
    }
  }
);

// Seller: update own product (resets important changes to pending for re-approval)
sellerProductsRouter.patch(
  "/:id",
  verifyToken,
  verifySeller,
  uploadDigitalAsset.single("digitalFile"),
  async (req: Request, res: Response, next: NextFunction) => {
    let replacementApplied = false;
    try {
      const productId = String(req.params.id);
      if (!Types.ObjectId.isValid(productId)) {
        throw new AppError("Invalid product ID.", 400);
      }

      const product = await ProductModel.findById(productId).select("+fileStorageKey");
      if (!product) {
        throw new AppError("Product not found.", 404);
      }

      if (String(product.sellerId) !== req.user!.id) {
        throw new AppError("Forbidden: you can only modify your own products.", 403);
      }

      const partialSchema = createProductSchema.partial();
      const parsed = partialSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(parsed.error.issues[0]?.message ?? "Invalid product update.", 400);
      }

      const data = parsed.data;
      const previousThumbnail = product.thumbnailUrl;
      if (data.title) product.title = data.title;
      if (data.shortDescription) product.shortDescription = data.shortDescription;
      if (data.fullDescription) product.fullDescription = data.fullDescription;
      if (data.thumbnailUrl) product.thumbnailUrl = data.thumbnailUrl;
      if (data.previewImages !== undefined) {
        product.previewImages = normalizeArrayInput(data.previewImages);
      } else if (
        data.thumbnailUrl &&
        (product.previewImages.length === 0 ||
          (product.previewImages.length === 1 &&
            product.previewImages[0] === previousThumbnail))
      ) {
        product.previewImages = [data.thumbnailUrl];
      }
      if (data.tags !== undefined) {
        product.tags = normalizeArrayInput(data.tags).slice(0, 12);
      }

      if (data.categoryId) {
        if (!Types.ObjectId.isValid(data.categoryId)) {
          throw new AppError("Invalid category selected.", 400);
        }
        const cat = await CategoryModel.findOne({ _id: data.categoryId, isActive: true }).lean();
        if (!cat) {
          throw new AppError("Selected category is invalid.", 400);
        }
        product.categoryId = cat._id;
        product.categoryName = cat.name;
      }

      const nextRegular = data.regularPrice ?? product.regularPrice;
      const nextDiscount =
        data.discountPrice === null
          ? null
          : data.discountPrice !== undefined
          ? data.discountPrice
          : product.discountPrice ?? null;

      if (nextDiscount !== null && (nextDiscount <= 0 || nextDiscount >= nextRegular)) {
        throw new AppError("Discount price must be greater than $0 and less than regular price.", 400);
      }

      product.regularPrice = nextRegular;
      product.discountPrice = nextDiscount;
      product.effectivePrice = nextDiscount !== null ? nextDiscount : nextRegular;

      const previousFileKey = product.fileStorageKey;
      if (req.file) {
        const fileExt = path.extname(req.file.originalname).replace(".", "").toUpperCase() || "FILE";
        product.fileStorageKey = req.file.filename;
        product.fileName = req.file.originalname;
        product.fileType = fileExt;
        product.fileSizeBytes = req.file.size;
        product.fileSizeLabel = formatFileSize(req.file.size);
      }

      // Return product to pending on update so seller cannot bypass Admin approval
      product.status = "pending";
      product.rejectionReason = "";

      const storage = getPrivateStorage();
      if (req.file) {
        const uploadedFile = req.file;
        await persistAssetWithRollback({
          storage,
          storageKey: uploadedFile.filename,
          tempFilePath: uploadedFile.path,
          contentType: uploadedFile.mimetype,
          persistFn: () => product.save(),
        });
      } else {
        await product.save();
      }
      replacementApplied = true;

      if (req.file && previousFileKey && previousFileKey !== product.fileStorageKey) {
        await storage.deleteFile(previousFileKey);
      }

      const safe = product.toObject();
      delete (safe as { fileStorageKey?: string }).fileStorageKey;

      res.status(200).json({
        success: true,
        message: "Product updated and resubmitted for Admin approval.",
        data: safe,
      });
    } catch (error) {
      await cleanupUploadedTempFile(req.file?.path, replacementApplied);
      next(error);
    }
  }
);

// Seller: delete or archive own product
sellerProductsRouter.delete(
  "/:id",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const productId = String(req.params.id);
      if (!Types.ObjectId.isValid(productId)) {
        throw new AppError("Invalid product ID.", 400);
      }

      const product = await ProductModel.findById(productId).select("+fileStorageKey");
      if (!product) {
        throw new AppError("Product not found.", 404);
      }
      if (String(product.sellerId) !== req.user!.id) {
        throw new AppError("Forbidden: you can only remove your own products.", 403);
      }

      const hasPaidOrders = await OrderModel.exists({
        paymentStatus: "paid",
        "items.productId": product._id,
      });

      if (hasPaidOrders) {
        product.status = "archived";
        await product.save();
        res.status(200).json({
          success: true,
          message: "Product archived to preserve existing buyer download access.",
          data: { id: product._id, status: "archived" },
        });
        return;
      }

      if (product.fileStorageKey) {
        await getPrivateStorage().deleteFile(product.fileStorageKey);
      }
      await product.deleteOne();

      res.status(200).json({
        success: true,
        message: "Product deleted successfully.",
      });
    } catch (error) {
      next(error);
    }
  }
);

export default productsRouter;
