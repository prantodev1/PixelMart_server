export interface ReviewSummaryForViewer {
  _id: string;
  rating: number;
  comment: string;
  isRemoved: boolean;
  moderationReason?: string;
}

export interface ReviewEligibilityResult {
  canReview: boolean;
  canEditReview: boolean;
  hasReviewed: boolean;
  existingReview: ReviewSummaryForViewer | null;
}

/**
 * Single source of truth for whether a viewer is eligible to write or edit a product review.
 */
export function evaluateReviewEligibility(params: {
  viewerId: string | null | undefined;
  viewerRole: string | null | undefined;
  sellerId: string | null | undefined;
  hasPaidPurchase: boolean;
  productExists: boolean;
  existingReview: ReviewSummaryForViewer | null;
}): ReviewEligibilityResult {
  const {
    viewerId,
    viewerRole,
    sellerId,
    hasPaidPurchase,
    productExists,
    existingReview,
  } = params;

  const isBuyer = Boolean(viewerId) && viewerRole === "buyer";
  const isNotOwnProduct =
    Boolean(viewerId) && Boolean(sellerId) && String(sellerId) !== String(viewerId);
  const hasReviewed = Boolean(existingReview);

  const canReview =
    isBuyer &&
    hasPaidPurchase &&
    productExists &&
    isNotOwnProduct &&
    !hasReviewed;

  const canEditReview =
    isBuyer &&
    Boolean(existingReview) &&
    !existingReview!.isRemoved;

  return {
    canReview,
    canEditReview,
    hasReviewed,
    existingReview,
  };
}
