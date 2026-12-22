import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { callStructuredAiProvider, isAiConfigured } from "../lib/aiProvider.js";
import {
  requireRole,
  verifyAdmin,
  verifyBuyer,
  verifySeller,
  verifyToken,
} from "../middlewares/auth.middleware.js";
import { AppError } from "../middlewares/errorHandler.js";
import { ProductModel } from "../models/Product.model.js";
import { runRoleBasedAiAssistant } from "../services/aiAssistant.service.js";

const aiRouter = Router();

const aiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many AI recommendation requests. Please wait a moment.",
  },
});

const recommendSchema = z.object({
  query: z.string().trim().min(3, "Please enter at least 3 characters.").max(300),
});

const assistantSchema = z.object({
  message: z.string().trim().min(3, "Please enter at least 3 characters.").max(500),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(1200),
      })
    )
    .max(8)
    .optional()
    .default([]),
});

interface AiModelRecommendation {
  productId: string;
  reason: string;
}

interface AiModelJson {
  summary?: string;
  recommendations?: AiModelRecommendation[];
}

// Public product discovery endpoint (preserved for guests & Explore/Home discovery)
aiRouter.post(
  "/recommend",
  aiRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!isAiConfigured()) {
        throw new AppError(
          "AI recommendation service is not configured. Set AI_API_KEY in server .env.",
          503
        );
      }

      const parsed = recommendSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(parsed.error.issues[0]?.message ?? "Invalid search query.", 400);
      }

      const approvedProducts = await ProductModel.find({ status: "approved" })
        .select(
          "_id title slug categoryName shortDescription effectivePrice regularPrice discountPrice tags fileType averageRating totalSales thumbnailUrl sellerName"
        )
        .sort({ totalSales: -1, averageRating: -1 })
        .limit(40)
        .lean();

      if (approvedProducts.length === 0) {
        res.status(200).json({
          success: true,
          data: {
            summary: "No approved products are available in the catalog yet.",
            recommendations: [],
          },
        });
        return;
      }

      const catalogContext = approvedProducts.map((p) => ({
        id: String(p._id),
        title: p.title,
        category: p.categoryName,
        price: p.effectivePrice,
        fileType: p.fileType,
        rating: p.averageRating,
        tags: p.tags,
        summary: p.shortDescription,
      }));

      const prompt = [
        `User request: "${parsed.data.query}"`,
        "Choose up to 4 best matching products strictly from the JSON array below.",
        "Return strict JSON with shape:",
        '{"summary": "1-2 sentence helpful recommendation summary", "recommendations": [{"productId": "exact id from catalog", "reason": "short tailored reason"}]}',
        "Catalog:",
        JSON.stringify(catalogContext),
      ].join("\n\n");

      const aiResponse = await callStructuredAiProvider<AiModelJson>({
        systemInstruction:
          "You are PixelMart's product discovery assistant. Only recommend products from the provided approved catalog JSON. Never invent product IDs.",
        userPrompt: prompt,
        temperature: 0.3,
      });

      const productMap = new Map(approvedProducts.map((p) => [String(p._id), p]));

      const verifiedRecommendations = (aiResponse.recommendations ?? [])
        .filter((rec) => rec && typeof rec.productId === "string" && productMap.has(rec.productId))
        .slice(0, 4)
        .map((rec) => ({
          reason: rec.reason || "Recommended based on your requirements.",
          product: productMap.get(rec.productId)!,
        }));

      res.status(200).json({
        success: true,
        data: {
          summary:
            aiResponse.summary ||
            "Here are the closest approved digital products matching your request.",
          recommendations: verifiedRecommendations,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

async function handleRoleAssistantRequest(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const parsed = assistantSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(parsed.error.issues[0]?.message ?? "Invalid assistant message.", 400);
    }

    const result = await runRoleBasedAiAssistant({
      userId: req.user!.id,
      role: req.user!.role,
      message: parsed.data.message,
      history: parsed.data.history,
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

// Authenticated role-aware AI assistant (role always derived from verified DB identity)
aiRouter.post(
  "/assistant",
  aiRateLimiter,
  verifyToken,
  requireRole("buyer", "seller", "admin"),
  handleRoleAssistantRequest
);

aiRouter.post(
  "/assistant/buyer",
  aiRateLimiter,
  verifyToken,
  verifyBuyer,
  handleRoleAssistantRequest
);

aiRouter.post(
  "/assistant/seller",
  aiRateLimiter,
  verifyToken,
  verifySeller,
  handleRoleAssistantRequest
);

aiRouter.post(
  "/assistant/admin",
  aiRateLimiter,
  verifyToken,
  verifyAdmin,
  handleRoleAssistantRequest
);

export default aiRouter;
