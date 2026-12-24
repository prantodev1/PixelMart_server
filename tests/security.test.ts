import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import app from "../src/app.js";
import {
  normalizeUrl,
  resolveBetterAuthSecret,
  resolveDnsServers,
  resolveMongoDbName,
} from "../src/config/env.js";
import {
  buildDemoPdfBuffer,
  ensureDemoProductAssets,
  isValidAdminPassword,
} from "../src/config/seed.js";
import { cleanupUploadedTempFile, getPrivateStorage } from "../src/lib/storage.js";
import { parseProductFilterParams } from "../src/routes/products.route.js";

test("production BETTER_AUTH_SECRET validation fails fast when missing or weak", () => {
  assert.throws(
    () => resolveBetterAuthSecret({ nodeEnv: "production", rawSecret: "" }),
    /FATAL: BETTER_AUTH_SECRET/
  );
  assert.throws(
    () => resolveBetterAuthSecret({ nodeEnv: "production", rawSecret: "short-secret" }),
    /FATAL: BETTER_AUTH_SECRET/
  );
  assert.throws(
    () =>
      resolveBetterAuthSecret({
        nodeEnv: "production",
        rawSecret: "replace-with-a-long-random-secret-value",
      }),
    /FATAL: BETTER_AUTH_SECRET/
  );

  const prodSecret = "a".repeat(32);
  assert.equal(
    resolveBetterAuthSecret({ nodeEnv: "production", rawSecret: prodSecret }),
    prodSecret
  );

  const devFallback = resolveBetterAuthSecret({
    nodeEnv: "development",
    rawSecret: "",
  });
  assert.ok(devFallback.length >= 32);
});

test("ensureDemoProductAssets uploads PDF files and migrates legacy demo metadata", async () => {
  const uploadedKeys: string[] = [];
  const updatedProducts: Array<Record<string, unknown>> = [];
  const storage = {
    exists: async () => false,
    stat: async () => ({ exists: false }),
    putFile: async (params: { storageKey: string; tempFilePath: string }) => {
      const content = fs.readFileSync(params.tempFilePath, "utf8");
      assert.ok(content.startsWith("%PDF-1.4"));
      assert.ok(content.trimEnd().endsWith("%%EOF"));
      uploadedKeys.push(params.storageKey);
    },
  } as unknown as Parameters<typeof ensureDemoProductAssets>[0];

  const restored = await ensureDemoProductAssets(storage, {
    loadPreviewImage: async () => null,
    findDemoProduct: async (slug) =>
      slug === "saasflow-nextjs-admin-kit"
        ? {
            fileStorageKey: "saasflow-nextjs-admin-kit-demo.zip",
            fileName: "saasflow-nextjs-admin-kit.zip",
            fileType: "ZIP",
            fileSizeBytes: 110,
          }
        : null,
    updateDemoProduct: async (_slug, patch) => {
      updatedProducts.push(patch);
    },
  });

  assert.equal(restored, 1);
  assert.deepEqual(uploadedKeys, ["saasflow-nextjs-admin-kit-demo.pdf"]);
  assert.equal(updatedProducts.length, 1);
  assert.equal(updatedProducts[0].fileName, "saasflow-nextjs-admin-kit.pdf");
  assert.equal(updatedProducts[0].fileType, "PDF");
});

test("buildDemoPdfBuffer produces a valid multi-page PDF with an xref table", () => {
  const pdf = buildDemoPdfBuffer({
    title: "Demo Kit",
    assetContent: "Line one\nLine two (with parentheses)",
    shortDescription: "A polished demo asset.",
    fullDescription: "Longer description of the demo asset contents.",
    highlights: ["First highlight", "Second highlight"],
    slug: "demo-kit",
    fileName: "demo-kit.pdf",
  }).toString("ascii");
  assert.ok(pdf.startsWith("%PDF-1.4\n"));
  assert.match(pdf, /\/Type \/Catalog/);
  assert.match(pdf, /\/Type \/Pages \/Kids \[[^\]]+\] \/Count 3/);
  assert.match(pdf, /xref\n0 \d+\n/);
  assert.match(pdf, /startxref\n\d+\n%%EOF/);
  assert.ok(pdf.includes("(Demo Kit) Tj"));
  assert.ok(pdf.trimEnd().endsWith("%%EOF"));
});

test("buildDemoPdfBuffer embeds a preview image on the Lumina design system PDF", () => {
  const jpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 0x03,
    0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
  ]);
  const pdf = buildDemoPdfBuffer(
    {
      title: "Lumina UI Design System",
      assetContent: "Design tokens and components.",
      slug: "lumina-ui-design-system",
      fileName: "lumina-ui-design-system.pdf",
      shortDescription: "A design system.",
      highlights: ["Color tokens"],
    },
    { previewImage: { data: jpeg, width: 16, height: 16 } }
  ).toString("ascii");
  assert.match(pdf, /\/Subtype \/Image/);
  assert.match(pdf, /\/Filter \/DCTDecode/);
  assert.ok(pdf.includes("COLOR TOKENS"));
  assert.ok(pdf.includes("COMPONENT LIBRARY"));
});

test("normalizeUrl strips trailing slashes consistently", () => {
  assert.equal(normalizeUrl("http://localhost:5000///", "http://fallback"), "http://localhost:5000");
  assert.equal(normalizeUrl(undefined, "http://localhost:3000/"), "http://localhost:3000");
});

test("resolveDnsServers parses, trims, and deduplicates custom resolvers", () => {
  assert.deepEqual(resolveDnsServers(undefined), []);
  assert.deepEqual(resolveDnsServers(" , "), []);
  assert.deepEqual(
    resolveDnsServers(" 8.8.8.8 , 1.1.1.1,8.8.8.8 ,"),
    ["8.8.8.8", "1.1.1.1"]
  );
});

test("parseProductFilterParams handles empty strings safely and rejects invalid ranges", () => {
  const emptyParams = parseProductFilterParams({
    minPrice: "",
    maxPrice: "",
    rating: "",
  });
  assert.equal(emptyParams.minPrice, null);
  assert.equal(emptyParams.maxPrice, null);
  assert.equal(emptyParams.minRating, null);

  assert.throws(
    () => parseProductFilterParams({ minPrice: "-5" }),
    /non-negative number/
  );
  assert.throws(
    () => parseProductFilterParams({ maxPrice: "abc" }),
    /non-negative number/
  );
  assert.throws(
    () => parseProductFilterParams({ minPrice: "50", maxPrice: "20" }),
    /minPrice cannot be greater than maxPrice/
  );
  assert.throws(
    () => parseProductFilterParams({ rating: "9" }),
    /between 0 and 5/
  );
});

test("cleanupUploadedTempFile deletes orphaned files on failure and preserves persisted files", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pixelmart-test-"));
  const orphanPath = path.join(tempDir, "orphan.zip");
  const persistedPath = path.join(tempDir, "persisted.zip");

  fs.writeFileSync(orphanPath, "temp");
  fs.writeFileSync(persistedPath, "keep");

  await cleanupUploadedTempFile(orphanPath, false);
  await cleanupUploadedTempFile(persistedPath, true);

  assert.equal(fs.existsSync(orphanPath), false);
  assert.equal(fs.existsSync(persistedPath), true);

  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("private storage neutralizes path traversal and Express does not serve private files", async () => {
  const storage = getPrivateStorage();
  const resolved = storage.resolvePath("../../etc/passwd");
  assert.equal(path.basename(resolved), "passwd");
  assert.ok(!resolved.includes(".."));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };

  const statusCode = await new Promise<number>((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${address.port}/storage/private-files/secret.zip`, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      })
      .on("error", reject);
  });

  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.equal(statusCode, 404);
});

test("isValidAdminPassword enforces signup password strength rules", () => {
  assert.equal(isValidAdminPassword("weak"), false);
  assert.equal(isValidAdminPassword("alllowercase1"), false);
  assert.equal(isValidAdminPassword("ALLUPPERCASE1"), false);
  assert.equal(isValidAdminPassword("AdminPass123"), true);
});

test("resolveMongoDbName defaults to pixelmart and blocks reserved database names", () => {
  assert.equal(resolveMongoDbName(undefined), "pixelmart");
  assert.equal(resolveMongoDbName("  "), "pixelmart");
  assert.equal(resolveMongoDbName("pixelmart"), "pixelmart");
  assert.equal(resolveMongoDbName("pixelmart_staging"), "pixelmart_staging");

  assert.throws(() => resolveMongoDbName("test"), /reserved database/);
  assert.throws(() => resolveMongoDbName("admin"), /reserved database/);
  assert.throws(() => resolveMongoDbName("local"), /reserved database/);
  assert.throws(() => resolveMongoDbName("pixel mart"), /invalid MongoDB database name/);
});
