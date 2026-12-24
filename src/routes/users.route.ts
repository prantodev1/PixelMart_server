import { Router, type NextFunction, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "../middlewares/errorHandler.js";
import { verifyBuyer, verifyToken } from "../middlewares/auth.middleware.js";
import { ProductModel } from "../models/Product.model.js";
import { UserModel } from "../models/User.model.js";

const usersRouter = Router();

const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  image: z
    .string()
    .trim()
    .max(500)
    .refine(
      (value) => value === "" || /^https?:\/\/.+/i.test(value),
      "Profile image must be a valid HTTP/HTTPS URL."
    )
    .optional(),
  phone: z.string().trim().max(30).optional(),
  billingAddress: z.string().trim().max(500).optional(),
  bio: z.string().trim().max(500).optional(),
  storeName: z.string().trim().max(80).optional(),
  storeDescription: z.string().trim().max(500).optional(),
});

const sellerApplicationSchema = z.object({
  storeName: z.string().trim().min(3, "Store name must be at least 3 characters.").max(80),
  storeDescription: z
    .string()
    .trim()
    .min(20, "Store description must be at least 20 characters.")
    .max(600),
  portfolioUrl: z.string().trim().max(300).optional().default(""),
  expertise: z.string().trim().max(160).optional().default(""),
});

usersRouter.get("/creators/featured", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const creators = await ProductModel.aggregate([
      { $match: { status: "approved" } },
      {
        $group: {
          _id: "$sellerId",
          publishedCount: { $sum: 1 },
          totalSales: { $sum: "$totalSales" },
          avgRating: { $avg: "$averageRating" },
        },
      },
      { $sort: { totalSales: -1, publishedCount: -1 } },
      { $limit: 6 },
      {
        $lookup: {
          from: "users",
          localField: "_id",
          foreignField: "_id",
          as: "seller",
        },
      },
      { $unwind: "$seller" },
      {
        $match: {
          "seller.role": { $in: ["seller", "admin"] },
          "seller.accountStatus": "active",
        },
      },
      {
        $project: {
          _id: "$seller._id",
          name: "$seller.name",
          storeName: "$seller.storeName",
          storeDescription: "$seller.storeDescription",
          image: "$seller.image",
          bio: "$seller.bio",
          publishedCount: 1,
          totalSales: 1,
          avgRating: { $round: ["$avgRating", 2] },
        },
      },
    ]);

    res.status(200).json({ success: true, data: creators });
  } catch (error) {
    next(error);
  }
});

usersRouter.get("/creators/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const idParam = String(req.params.id);
    if (!Types.ObjectId.isValid(idParam)) {
      throw new AppError("Invalid creator ID.", 400);
    }

    const seller = await UserModel.findOne({
      _id: idParam,
      role: { $in: ["seller", "admin"] },
      accountStatus: "active",
    })
      .select("name image bio storeName storeDescription createdAt")
      .lean();

    if (!seller) {
      throw new AppError("Creator not found.", 404);
    }

    const products = await ProductModel.find({
      sellerId: seller._id,
      status: "approved",
    })
      .select("-fileStorageKey")
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({
      success: true,
      data: {
        creator: seller,
        products,
      },
    });
  } catch (error) {
    next(error);
  }
});

usersRouter.get("/me", verifyToken, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await UserModel.findById(req.user!.id)
      .select("name email image role accountStatus phone billingAddress bio storeName storeDescription sellerApplication createdAt")
      .lean();

    if (!user) {
      throw new AppError("User not found.", 404);
    }

    res.status(200).json({ success: true, data: user });
  } catch (error) {
    next(error);
  }
});

usersRouter.patch("/me", verifyToken, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(parsed.error.issues[0]?.message ?? "Invalid profile data.", 400);
    }

    const updates: Record<string, string> = {};
    if (parsed.data.name !== undefined) updates.name = parsed.data.name;
    if (parsed.data.image !== undefined) updates.image = parsed.data.image;
    if (parsed.data.phone !== undefined) updates.phone = parsed.data.phone;
    if (parsed.data.billingAddress !== undefined) updates.billingAddress = parsed.data.billingAddress;
    if (parsed.data.bio !== undefined) updates.bio = parsed.data.bio;

    if (req.user!.role === "seller" || req.user!.role === "admin") {
      if (parsed.data.storeName !== undefined) updates.storeName = parsed.data.storeName;
      if (parsed.data.storeDescription !== undefined) {
        updates.storeDescription = parsed.data.storeDescription;
      }
    }

    if (Object.keys(updates).length === 0) {
      throw new AppError("No profile fields were provided to update.", 400);
    }

    const updated = await UserModel.findByIdAndUpdate(
      req.user!.id,
      { $set: updates },
      { new: true }
    )
      .select("name email image role accountStatus phone billingAddress bio storeName storeDescription sellerApplication")
      .lean();

    if (!updated) {
      throw new AppError("User not found.", 404);
    }

    res.status(200).json({
      success: true,
      message: "Profile updated successfully.",
      data: updated,
    });
  } catch (error) {
    next(error);
  }
});

usersRouter.get(
  "/seller-application",
  verifyToken,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await UserModel.findById(req.user!.id)
        .select("role sellerApplication storeName storeDescription")
        .lean();
      if (!user) {
        throw new AppError("User not found.", 404);
      }
      res.status(200).json({ success: true, data: user });
    } catch (error) {
      next(error);
    }
  }
);

usersRouter.post(
  "/seller-application",
  verifyToken,
  verifyBuyer,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = sellerApplicationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(
          parsed.error.issues[0]?.message ?? "Invalid seller application details.",
          400
        );
      }

      const user = await UserModel.findById(req.user!.id);
      if (!user) {
        throw new AppError("User not found.", 404);
      }

      if (user.sellerApplication?.status === "pending") {
        throw new AppError("You already have a pending seller application.", 409);
      }

      user.sellerApplication = {
        status: "pending",
        storeName: parsed.data.storeName,
        storeDescription: parsed.data.storeDescription,
        portfolioUrl: parsed.data.portfolioUrl,
        expertise: parsed.data.expertise,
        rejectionReason: "",
        submittedAt: new Date(),
      };
      await user.save();

      res.status(201).json({
        success: true,
        message: "Seller application submitted and pending Admin approval.",
        data: user.sellerApplication,
      });
    } catch (error) {
      next(error);
    }
  }
);

export default usersRouter;
