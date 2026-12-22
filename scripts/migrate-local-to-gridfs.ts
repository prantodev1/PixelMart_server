import fs from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import { connectDatabase, disconnectDatabase } from "../src/config/db.js";
import { env } from "../src/config/env.js";
import { createGridFsStorageFromEnv, sanitizeStorageKey } from "../src/lib/storage.js";
import { ProductModel } from "../src/models/Product.model.js";

const MAX_RETRIES = 3;

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

async function withRetries<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < MAX_RETRIES) {
        const delayMs = 500 * attempt;
        console.warn(
          `[retry ${attempt}/${MAX_RETRIES - 1}] ${label} failed, retrying in ${delayMs}ms...`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

async function main(): Promise<void> {
  const dryRun = hasFlag("--dry-run");
  const verifyOnly = hasFlag("--verify-only");

  if (dryRun && verifyOnly) {
    throw new Error("Specify either --dry-run or --verify-only, not both.");
  }

  const db = await connectDatabase();
  if (!db.connected) {
    throw new Error(`MongoDB connection unavailable: ${db.reason ?? "unknown reason"}`);
  }

  const gridfs = createGridFsStorageFromEnv();

  if (!dryRun && !verifyOnly && mongoose.connection.db) {
    await mongoose.connection.db
      .collection(`${env.gridfsBucketName}.files`)
      .createIndex({ filename: 1, uploadDate: -1 })
      .catch(() => {});
  }

  const products = await ProductModel.find({})
    .select("+fileStorageKey title fileName fileSizeBytes status")
    .sort({ createdAt: 1 })
    .lean();

  console.log(
    `Mode: ${verifyOnly ? "VERIFY-ONLY" : dryRun ? "DRY-RUN" : "MIGRATE"} | Database: ${db.database} | Bucket: ${env.gridfsBucketName} | Products found: ${products.length}`
  );

  let verifiedCount = 0;
  let uploadedCount = 0;
  let skippedCount = 0;
  let wouldUploadCount = 0;
  let failureCount = 0;

  for (const product of products) {
    const rawKey = product.fileStorageKey || "";
    const title = product.title || String(product._id);

    let safeKey: string;
    try {
      safeKey = sanitizeStorageKey(rawKey);
    } catch {
      console.error(`[ERROR] Invalid storageKey on product "${title}" (${product._id})`);
      failureCount += 1;
      continue;
    }

    const remoteStat = await withRetries(`GridFS stat ${safeKey}`, () =>
      gridfs.stat(safeKey)
    );
    const matchesExpectedSize =
      remoteStat.exists && remoteStat.sizeBytes === product.fileSizeBytes;

    if (verifyOnly) {
      if (matchesExpectedSize) {
        console.log(
          `[OK] ${safeKey} (${product.fileSizeBytes} bytes) — "${title}"`
        );
        verifiedCount += 1;
      } else {
        console.error(
          `[MISSING/MISMATCH] ${safeKey}: exists=${remoteStat.exists}, gridfsSize=${remoteStat.sizeBytes ?? "none"}, expected=${product.fileSizeBytes} — "${title}"`
        );
        failureCount += 1;
      }
      continue;
    }

    if (matchesExpectedSize) {
      console.log(
        `[SKIP] Already in GridFS with matching size (${product.fileSizeBytes} bytes): ${safeKey}`
      );
      skippedCount += 1;
      continue;
    }

    const localPath = path.resolve(env.privateStorageDir, safeKey);
    const localExists = fs.existsSync(localPath);
    if (!localExists) {
      console.error(`[ERROR] Local file missing for "${title}"`);
      failureCount += 1;
      continue;
    }

    const localStat = await fs.promises.stat(localPath);
    if (localStat.size !== product.fileSizeBytes) {
      console.error(
        `[ERROR] Local file size mismatch for ${safeKey}: disk=${localStat.size}, db=${product.fileSizeBytes}`
      );
      failureCount += 1;
      continue;
    }

    if (dryRun) {
      console.log(
        `[DRY-RUN] Would upload ${safeKey} (${localStat.size} bytes) — "${title}"`
      );
      wouldUploadCount += 1;
      continue;
    }

    await withRetries(`GridFS upload ${safeKey}`, () =>
      gridfs.putFile({
        storageKey: safeKey,
        tempFilePath: localPath,
        contentType: "application/octet-stream",
      })
    );

    const postStat = await withRetries(`Verify ${safeKey}`, () => gridfs.stat(safeKey));
    if (!postStat.exists || postStat.sizeBytes !== product.fileSizeBytes) {
      console.error(
        `[ERROR] Post-upload verification failed for ${safeKey}: gridfsSize=${postStat.sizeBytes ?? "none"}, expected=${product.fileSizeBytes}`
      );
      failureCount += 1;
      continue;
    }

    console.log(
      `[UPLOADED] ${safeKey} (${postStat.sizeBytes} bytes verified) — "${title}"`
    );
    uploadedCount += 1;
  }

  console.log("--- Migration Summary ---");
  console.log(
    JSON.stringify(
      {
        mode: verifyOnly ? "verify-only" : dryRun ? "dry-run" : "migrate",
        bucket: env.gridfsBucketName,
        totalProducts: products.length,
        verifiedCount,
        uploadedCount,
        skippedCount,
        wouldUploadCount,
        failureCount,
      },
      null,
      2
    )
  );

  if (failureCount > 0) {
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error("Migration script failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabase().catch(() => {});
  });
