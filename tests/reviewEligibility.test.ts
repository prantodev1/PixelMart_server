import assert from "node:assert/strict";
import test from "node:test";
import { evaluateReviewEligibility } from "../src/lib/reviewEligibility.js";

test("evaluateReviewEligibility enforces paid purchase, role, ownership, and existing review rules", () => {
  const buyerId = "507f1f77bcf86cd799439011";
  const sellerId = "507f1f77bcf86cd799439012";

  // Eligible buyer with paid purchase and no existing review
  const eligible = evaluateReviewEligibility({
    viewerId: buyerId,
    viewerRole: "buyer",
    sellerId,
    hasPaidPurchase: true,
    productExists: true,
    existingReview: null,
  });
  assert.equal(eligible.canReview, true);
  assert.equal(eligible.canEditReview, false);
  assert.equal(eligible.hasReviewed, false);

  // Unpaid order cannot review
  const unpaid = evaluateReviewEligibility({
    viewerId: buyerId,
    viewerRole: "buyer",
    sellerId,
    hasPaidPurchase: false,
    productExists: true,
    existingReview: null,
  });
  assert.equal(unpaid.canReview, false);

  // Seller cannot review own product
  const ownProduct = evaluateReviewEligibility({
    viewerId: sellerId,
    viewerRole: "buyer",
    sellerId,
    hasPaidPurchase: true,
    productExists: true,
    existingReview: null,
  });
  assert.equal(ownProduct.canReview, false);

  // Non-buyer role cannot review
  const nonBuyer = evaluateReviewEligibility({
    viewerId: buyerId,
    viewerRole: "seller",
    sellerId,
    hasPaidPurchase: true,
    productExists: true,
    existingReview: null,
  });
  assert.equal(nonBuyer.canReview, false);

  // Existing active review switches to canEditReview = true, canReview = false
  const alreadyReviewed = evaluateReviewEligibility({
    viewerId: buyerId,
    viewerRole: "buyer",
    sellerId,
    hasPaidPurchase: true,
    productExists: true,
    existingReview: {
      _id: "rev-1",
      rating: 5,
      comment: "Excellent template!",
      isRemoved: false,
    },
  });
  assert.equal(alreadyReviewed.canReview, false);
  assert.equal(alreadyReviewed.canEditReview, true);
  assert.equal(alreadyReviewed.hasReviewed, true);

  // Moderated/removed review cannot be edited
  const removedReview = evaluateReviewEligibility({
    viewerId: buyerId,
    viewerRole: "buyer",
    sellerId,
    hasPaidPurchase: true,
    productExists: true,
    existingReview: {
      _id: "rev-2",
      rating: 1,
      comment: "Removed comment",
      isRemoved: true,
      moderationReason: "Violation",
    },
  });
  assert.equal(removedReview.canReview, false);
  assert.equal(removedReview.canEditReview, false);
});
