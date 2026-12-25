import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { createApp } from "../src/app.js";
import { MAX_WISHLIST_ITEMS, mergeWishlistWithProducts } from "../src/lib/wishlist.js";

test("mergeWishlistWithProducts preserves saved order, deduplicates, and drops unapproved products", () => {
  const savedAt = new Date("2026-02-01T10:00:00.000Z");
  const rows = [
    { productId: "p2", createdAt: savedAt },
    { productId: "p1", createdAt: "2026-01-15T08:30:00.000Z" },
    { productId: "p2", createdAt: savedAt },
    { productId: "missing", createdAt: savedAt },
    { productId: "pending", createdAt: savedAt },
  ];
  const products = [
    { _id: "p1", title: "First", status: "approved" },
    { _id: "p2", title: "Second", status: "approved" },
    { _id: "pending", title: "Hidden", status: "pending" },
  ];

  const merged = mergeWishlistWithProducts(rows, products);
  assert.deepEqual(
    merged.map((entry) => entry.product.title),
    ["Second", "First"]
  );
  assert.equal(merged[0]?.savedAt, "2026-02-01T10:00:00.000Z");
  assert.equal(merged[1]?.savedAt, "2026-01-15T08:30:00.000Z");
});

test("mergeWishlistWithProducts tolerates invalid dates and empty inputs", () => {
  assert.deepEqual(mergeWishlistWithProducts([], []), []);
  const merged = mergeWishlistWithProducts(
    [{ productId: "p1", createdAt: "not-a-date" }],
    [{ _id: "p1", title: "First", status: "approved" }]
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.savedAt, null);
});

test("wishlist API requires authentication and exposes a bounded saved-item limit", async () => {
  assert.ok(MAX_WISHLIST_ITEMS > 0 && MAX_WISHLIST_ITEMS <= 250);
  const app = createApp({
    ensureInitialized: async () => ({
      connected: true,
      database: "pixelmart",
      reuseExistingConnection: true,
    }),
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };

  try {
    const base = `http://127.0.0.1:${address.port}/api/wishlist`;
    const getRes = await fetch(base);
    assert.equal(getRes.status, 401);

    const postRes = await fetch(`${base}/507f1f77bcf86cd799439011`, { method: "POST" });
    assert.equal(postRes.status, 401);

    const deleteRes = await fetch(`${base}/507f1f77bcf86cd799439011`, {
      method: "DELETE",
    });
    assert.equal(deleteRes.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
