import { Types } from "mongoose";
import { ProductModel } from "../models/Product.model.js";
import { ReviewModel } from "../models/Review.model.js";

export async function recalculateProductRating(productId: Types.ObjectId | string): Promise<void> {
  const objectId = typeof productId === "string" ? new Types.ObjectId(productId) : productId;

  const stats = await ReviewModel.aggregate<{ avgRating: number; count: number }>([
    { $match: { productId: objectId, isRemoved: false } },
    {
      $group: {
        _id: "$productId",
        avgRating: { $avg: "$rating" },
        count: { $sum: 1 },
      },
    },
  ]);

  const avgRating = stats[0] ? Number(stats[0].avgRating.toFixed(2)) : 0;
  const count = stats[0] ? stats[0].count : 0;

  await ProductModel.updateOne(
    { _id: objectId },
    { $set: { averageRating: avgRating, reviewCount: count } }
  );
}
