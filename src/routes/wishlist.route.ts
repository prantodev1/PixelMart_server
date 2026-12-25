import { Router, type NextFunction, type Request, type Response } from "express";
import { Types } from "mongoose";
import { MAX_WISHLIST_ITEMS, mergeWishlistWithProducts } from "../lib/wishlist.js";
import { AppError } from "../middlewares/errorHandler.js";
import { verifyBuyer, verifyToken } from "../middlewares/auth.middleware.js";
import { ProductModel } from "../models/Product.model.js";
import { WishlistItemModel } from "../models/WishlistItem.model.js";

const wishlistRouter = Router();

// Every wishlist operation is scoped to the authenticated buyer from the verified token.
wishlistRouter.use(verifyToken, verifyBuyer);

wishlistRouter.get("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await WishlistItemModel.find({ userId: req.user!.id })
      .sort({ createdAt: -1 })
      .lean();

    const productIds = rows.map((row) => row.productId);
    const products =
      productIds.length > 0
        ? await ProductModel.find({
            _id: { $in: productIds },
            status: "approved",
          })
            .select("-fileStorageKey")
            .lean()
        : [];

    const data = mergeWishlistWithProducts(rows, products);
    res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

wishlistRouter.post("/:productId", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const productId = String(req.params.productId);
    if (!Types.ObjectId.isValid(productId)) {
      throw new AppError("Invalid product ID.", 400);
    }

    const product = await ProductModel.findOne({ _id: productId, status: "approved" })
      .select("_id sellerId title")
      .lean();
    if (!product) {
      throw new AppError("Product not found or is not available.", 404);
    }
    if (String(product.sellerId) === req.user!.id) {
      throw new AppError("You cannot save your own product.", 400);
    }

    const existing = await WishlistItemModel.findOne({
      userId: req.user!.id,
      productId,
    }).lean();
    if (existing) {
      res.status(200).json({
        success: true,
        message: "Product is already in your saved items.",
        data: { productId, saved: true },
      });
      return;
    }

    const savedCount = await WishlistItemModel.countDocuments({ userId: req.user!.id });
    if (savedCount >= MAX_WISHLIST_ITEMS) {
      throw new AppError(
        `Saved items list is full (maximum ${MAX_WISHLIST_ITEMS} products). Remove an item before adding another.`,
        400
      );
    }

    await WishlistItemModel.create({
      userId: req.user!.id,
      productId: product._id,
    });

    res.status(201).json({
      success: true,
      message: `Saved "${product.title}" to your list.`,
      data: { productId, saved: true },
    });
  } catch (error) {
    next(error);
  }
});

wishlistRouter.delete("/:productId", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const productId = String(req.params.productId);
    if (!Types.ObjectId.isValid(productId)) {
      throw new AppError("Invalid product ID.", 400);
    }

    await WishlistItemModel.deleteOne({
      userId: req.user!.id,
      productId,
    });

    res.status(200).json({
      success: true,
      message: "Removed from saved items.",
      data: { productId, saved: false },
    });
  } catch (error) {
    next(error);
  }
});

export default wishlistRouter;
