import { Router, type NextFunction, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { recalculateProductRating } from "../lib/rating.js";
import { AppError } from "../middlewares/errorHandler.js";
import { verifyBuyer, verifySeller, verifyToken } from "../middlewares/auth.middleware.js";
import { OrderModel } from "../models/Order.model.js";
import { ProductModel } from "../models/Product.model.js";
import { ReviewModel } from "../models/Review.model.js";

const reviewsRouter = Router();

const createReviewSchema = z.object({
  productId: z.string().trim().min(1),
  rating: z.coerce.number().int().min(1).max(5),
  comment: z.string().trim().min(5, "Review comment must be at least 5 characters.").max(1000),
});

const updateReviewSchema = z.object({
  rating: z.coerce.number().int().min(1).max(5).optional(),
  comment: z.string().trim().min(5).max(1000).optional(),
});

// Public: latest verified reviews for homepage
reviewsRouter.get("/public", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const reviews = await ReviewModel.find({ isRemoved: false })
      .select("_id productId productTitle sellerId buyerName buyerImage rating comment isRemoved createdAt updatedAt")
      .sort({ createdAt: -1 })
      .limit(6)
      .lean();

    res.status(200).json({ success: true, data: reviews });
  } catch (error) {
    next(error);
  }
});

// Buyer: list own reviews
reviewsRouter.get(
  "/my",
  verifyToken,
  verifyBuyer,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const reviews = await ReviewModel.find({ buyerId: req.user!.id })
        .sort({ createdAt: -1 })
        .lean();

      res.status(200).json({ success: true, data: reviews });
    } catch (error) {
      next(error);
    }
  }
);

// Seller: view customer reviews on own products (read-only, filterable by product & rating)
reviewsRouter.get(
  "/seller",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const productId = typeof req.query.productId === "string" ? req.query.productId.trim() : "";
      const rating = Number(req.query.rating);

      const filter: Record<string, unknown> = {
        sellerId: req.user!.id,
        isRemoved: false,
      };

      if (productId && productId !== "all" && Types.ObjectId.isValid(productId)) {
        filter.productId = new Types.ObjectId(productId);
      }

      if (Number.isFinite(rating) && rating >= 1 && rating <= 5) {
        filter.rating = rating;
      }

      const reviews = await ReviewModel.find(filter).sort({ createdAt: -1 }).lean();
      res.status(200).json({ success: true, data: reviews });
    } catch (error) {
      next(error);
    }
  }
);

// Buyer: create 1 review per verified purchased product (never own product)
reviewsRouter.post(
  "/",
  verifyToken,
  verifyBuyer,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createReviewSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(parsed.error.issues[0]?.message ?? "Invalid review input.", 400);
      }

      const { productId, rating, comment } = parsed.data;
      if (!Types.ObjectId.isValid(productId)) {
        throw new AppError("Invalid product ID.", 400);
      }

      const product = await ProductModel.findById(productId).lean();
      if (!product) {
        throw new AppError("Product not found.", 404);
      }

      if (String(product.sellerId) === req.user!.id) {
        throw new AppError("Sellers cannot review their own products.", 403);
      }

      const verifiedOrder = await OrderModel.findOne({
        buyerId: req.user!.id,
        paymentStatus: "paid",
        "items.productId": product._id,
      }).lean();

      if (!verifiedOrder) {
        throw new AppError(
          "Only verified buyers who completed payment for this product can leave a review.",
          403
        );
      }

      const existing = await ReviewModel.findOne({
        productId: product._id,
        buyerId: req.user!.id,
      }).lean();

      if (existing) {
        throw new AppError("You have already reviewed this product.", 409);
      }

      const review = await ReviewModel.create({
        productId: product._id,
        productTitle: product.title,
        sellerId: product.sellerId,
        buyerId: req.user!.id,
        buyerName: req.user!.name,
        buyerImage: req.user!.image || "",
        orderId: verifiedOrder._id,
        rating,
        comment,
      });

      await recalculateProductRating(product._id);

      res.status(201).json({
        success: true,
        message: "Review submitted successfully.",
        data: review,
      });
    } catch (error) {
      next(error);
    }
  }
);

// Buyer: update own review
reviewsRouter.patch(
  "/:id",
  verifyToken,
  verifyBuyer,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const reviewId = String(req.params.id);
      if (!Types.ObjectId.isValid(reviewId)) {
        throw new AppError("Invalid review ID.", 400);
      }

      const parsed = updateReviewSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(parsed.error.issues[0]?.message ?? "Invalid review update.", 400);
      }

      const review = await ReviewModel.findById(reviewId);
      if (!review) {
        throw new AppError("Review not found.", 404);
      }
      if (String(review.buyerId) !== req.user!.id) {
        throw new AppError("Forbidden: you can only edit your own reviews.", 403);
      }
      if (review.isRemoved) {
        throw new AppError("This review was removed by moderation and cannot be edited.", 403);
      }

      if (parsed.data.rating !== undefined) review.rating = parsed.data.rating;
      if (parsed.data.comment !== undefined) review.comment = parsed.data.comment;
      await review.save();

      await recalculateProductRating(review.productId);

      res.status(200).json({
        success: true,
        message: "Review updated successfully.",
        data: review,
      });
    } catch (error) {
      next(error);
    }
  }
);

// Buyer: delete own review
reviewsRouter.delete(
  "/:id",
  verifyToken,
  verifyBuyer,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const reviewId = String(req.params.id);
      if (!Types.ObjectId.isValid(reviewId)) {
        throw new AppError("Invalid review ID.", 400);
      }

      const review = await ReviewModel.findById(reviewId);
      if (!review) {
        throw new AppError("Review not found.", 404);
      }
      if (String(review.buyerId) !== req.user!.id) {
        throw new AppError("Forbidden: you can only delete your own reviews.", 403);
      }

      const productId = review.productId;
      await review.deleteOne();
      await recalculateProductRating(productId);

      res.status(200).json({
        success: true,
        message: "Review deleted successfully.",
      });
    } catch (error) {
      next(error);
    }
  }
);

export default reviewsRouter;
