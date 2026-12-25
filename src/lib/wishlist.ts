export const MAX_WISHLIST_ITEMS = 100;

export interface WishlistRowForMerge {
  productId: unknown;
  createdAt?: Date | string | null;
}

export interface WishlistProductForMerge {
  _id: unknown;
  status?: string;
}

export interface MergedWishlistEntry<TProduct> {
  savedAt: string | null;
  product: TProduct;
}

function toIsoDate(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Preserves the buyer's newest-first saved order, drops products that are no longer
 * publicly approved, and avoids returning any private product fields.
 */
export function mergeWishlistWithProducts<TProduct extends WishlistProductForMerge>(
  rows: WishlistRowForMerge[],
  products: TProduct[]
): MergedWishlistEntry<TProduct>[] {
  const productById = new Map<string, TProduct>();
  for (const product of products) {
    if (product.status && product.status !== "approved") continue;
    productById.set(String(product._id), product);
  }

  const seen = new Set<string>();
  const merged: MergedWishlistEntry<TProduct>[] = [];
  for (const row of rows) {
    const productId = String(row.productId);
    if (seen.has(productId)) continue;
    const product = productById.get(productId);
    if (!product) continue;
    seen.add(productId);
    merged.push({
      savedAt: toIsoDate(row.createdAt),
      product,
    });
  }
  return merged;
}
