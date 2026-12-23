import assert from "node:assert/strict";
import test from "node:test";
import { createProductSchema } from "../src/routes/products.route.js";

const validProductPayload = {
  title: "Seller Launch Kit",
  categoryId: "507f1f77bcf86cd799439011",
  shortDescription: "A complete starter kit for launching digital products.",
  fullDescription:
    "A complete starter kit containing templates, source files, and setup instructions.",
  thumbnailUrl: "https://example.com/thumbnail.png",
  regularPrice: "49",
};

test("createProductSchema treats blank, null, and missing discount prices as no discount", () => {
  for (const value of ["", "   ", null]) {
    const parsed = createProductSchema.safeParse({
      ...validProductPayload,
      discountPrice: value,
    });
    assert.equal(parsed.success, true);
    assert.equal(parsed.data?.discountPrice, null);
  }

  const parsedMissing = createProductSchema.safeParse(validProductPayload);
  assert.equal(parsedMissing.success, true);
  assert.equal(parsedMissing.data?.discountPrice, undefined);
});

test("createProductSchema coerces valid discount prices and rejects invalid values", () => {
  const parsed = createProductSchema.safeParse({
    ...validProductPayload,
    discountPrice: "29.50",
  });
  assert.equal(parsed.success, true);
  assert.equal(parsed.data?.discountPrice, 29.5);

  assert.equal(
    createProductSchema.safeParse({
      ...validProductPayload,
      discountPrice: "-1",
    }).success,
    false
  );
  assert.equal(
    createProductSchema.safeParse({
      ...validProductPayload,
      discountPrice: "not-a-number",
    }).success,
    false
  );
});

test("createProductSchema parses and validates preview image inputs", () => {
  const jsonString = createProductSchema.safeParse({
    ...validProductPayload,
    previewImages: JSON.stringify([
      "https://example.com/preview-1.png",
      "https://example.com/preview-2.png",
    ]),
  });
  assert.equal(jsonString.success, true);
  assert.deepEqual(jsonString.data?.previewImages, [
    "https://example.com/preview-1.png",
    "https://example.com/preview-2.png",
  ]);

  const commaSeparated = createProductSchema.safeParse({
    ...validProductPayload,
    previewImages:
      "https://example.com/preview-1.png, https://example.com/preview-2.png",
  });
  assert.equal(commaSeparated.success, true);
  assert.deepEqual(commaSeparated.data?.previewImages, [
    "https://example.com/preview-1.png",
    "https://example.com/preview-2.png",
  ]);

  const invalid = createProductSchema.safeParse({
    ...validProductPayload,
    previewImages: JSON.stringify(["not-a-valid-url"]),
  });
  assert.equal(invalid.success, false);
});

test("partial product updates can clear a discount with an empty string", () => {
  const parsed = createProductSchema.partial().safeParse({ discountPrice: "" });
  assert.equal(parsed.success, true);
  assert.equal(parsed.data?.discountPrice, null);
});
