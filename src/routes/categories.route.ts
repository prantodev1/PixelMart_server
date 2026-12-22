import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { AppError } from "../middlewares/errorHandler.js";
import { verifyAdmin, verifyToken } from "../middlewares/auth.middleware.js";
import { CategoryModel } from "../models/Category.model.js";

const categoriesRouter = Router();

const categorySchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(240).optional().default(""),
  icon: z.string().trim().max(40).optional().default("Layers"),
  isActive: z.boolean().optional().default(true),
});

function toSlug(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

categoriesRouter.get("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const includeInactive = req.query.includeInactive === "true";
    const filter = includeInactive ? {} : { isActive: true };
    const categories = await CategoryModel.find(filter).sort({ name: 1 }).lean();
    res.status(200).json({ success: true, data: categories });
  } catch (error) {
    next(error);
  }
});

categoriesRouter.post(
  "/",
  verifyToken,
  verifyAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = categorySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(parsed.error.issues[0]?.message ?? "Invalid category data.", 400);
      }
      const slug = toSlug(parsed.data.name);
      const exists = await CategoryModel.findOne({ $or: [{ slug }, { name: parsed.data.name }] }).lean();
      if (exists) {
        throw new AppError("Category already exists.", 409);
      }

      const category = await CategoryModel.create({
        ...parsed.data,
        slug,
      });

      res.status(201).json({ success: true, data: category });
    } catch (error) {
      next(error);
    }
  }
);

categoriesRouter.patch(
  "/:id",
  verifyToken,
  verifyAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = categorySchema.partial().safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(parsed.error.issues[0]?.message ?? "Invalid category update.", 400);
      }

      const updates: Record<string, unknown> = { ...parsed.data };
      if (parsed.data.name) {
        updates.slug = toSlug(parsed.data.name);
      }

      const updated = await CategoryModel.findByIdAndUpdate(
        String(req.params.id),
        { $set: updates },
        { new: true }
      ).lean();

      if (!updated) {
        throw new AppError("Category not found.", 404);
      }

      res.status(200).json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  }
);

export default categoriesRouter;
