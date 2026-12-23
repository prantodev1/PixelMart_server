import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import test from "node:test";
import type { Response } from "express";
import { ObjectId } from "mongodb";
import Stripe from "stripe";
import { createApp } from "../src/app.js";
import { connectDatabase } from "../src/config/db.js";
import {
  DEFAULT_GRIDFS_BUCKET_NAME,
  DEFAULT_MAX_UPLOAD_MB,
  env,
  resolveGridFsBucketName,
  resolveMaxUploadMb,
  resolveStorageDriver,
} from "../src/config/env.js";
import { createServerInitializer } from "../src/lib/bootstrap.js";
import {
  GridFsPrivateStorageProvider,
  LocalPrivateStorageProvider,
  createGridFsStorageFromEnv,
  persistAssetWithRollback,
  sanitizeStorageKey,
  type GridFsBucketLike,
  type GridFsFileDoc,
  type GridFsUploadStreamLike,
} from "../src/lib/storage.js";
import { MULTIPART_FIELD_OVERHEAD_BYTES } from "../src/lib/upload.js";
import { AppError } from "../src/middlewares/errorHandler.js";

function createInMemoryGridFsBucket(options?: { failNextUploadStream?: boolean }) {
  const files = new Map<string, GridFsFileDoc & { data: Buffer }>();
  let failNext = Boolean(options?.failNextUploadStream);
  let uploadSeq = 0;
  let abortedCount = 0;
  let deletedIds: string[] = [];

  const bucket: GridFsBucketLike = {
    openUploadStream(filename, opts) {
      const id = new ObjectId();
      const chunks: Buffer[] = [];
      const shouldFail = failNext;
      failNext = false;

      const stream = new Writable({
        write(chunk, _encoding, callback) {
          if (shouldFail) {
            callback(new Error("Simulated GridFS chunk write interruption"));
            return;
          }
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          callback();
        },
        final(callback) {
          const data = Buffer.concat(chunks);
          uploadSeq += 1;
          files.set(String(id), {
            _id: id,
            filename,
            length: data.length,
            uploadDate: new Date(Date.now() + uploadSeq * 10),
            metadata: opts?.metadata,
            data,
          });
          callback();
        },
      }) as GridFsUploadStreamLike;

      stream.id = id;
      stream.abort = async () => {
        abortedCount += 1;
        files.delete(String(id));
      };
      return stream;
    },
    openDownloadStream(id) {
      const doc = files.get(String(id));
      if (!doc) {
        return new Readable({
          read() {
            this.destroy(new Error(`FileNotFound: ${String(id)}`));
          },
        });
      }
      return Readable.from([doc.data]);
    },
    find(filter = {}) {
      let matched = Array.from(files.values()).filter((doc) => {
        if (typeof filter.filename === "string") {
          return doc.filename === filter.filename;
        }
        return true;
      });

      const cursor = {
        sort(sortObj: Record<string, 1 | -1>) {
          if (sortObj.uploadDate) {
            const dir = sortObj.uploadDate;
            matched = [...matched].sort((a, b) => {
              const ta = a.uploadDate?.getTime() ?? 0;
              const tb = b.uploadDate?.getTime() ?? 0;
              return (ta - tb) * dir;
            });
          }
          return cursor;
        },
        limit(value: number) {
          matched = matched.slice(0, value);
          return cursor;
        },
        async toArray() {
          return matched.map(({ data: _omit, ...doc }) => doc);
        },
      };

      return cursor;
    },
    async delete(id) {
      const key = String(id);
      deletedIds.push(key);
      if (!files.delete(key)) {
        throw new Error(`FileNotFound: ${key}`);
      }
    },
  };

  return {
    bucket,
    files,
    setFailNextUpload: (flag: boolean) => {
      failNext = flag;
    },
    getAbortedCount: () => abortedCount,
    getDeletedIds: () => deletedIds,
    resetDeletedIds: () => {
      deletedIds = [];
    },
  };
}

test("LocalPrivateStorageProvider supports putFile, stat, exists, and deleteFile", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pixelmart-local-storage-"));
  const tempSrc = path.join(rootDir, "upload.tmp");
  const storageDir = path.join(rootDir, "vault");
  fs.writeFileSync(tempSrc, "local-zip-bytes");

  try {
    const local = new LocalPrivateStorageProvider(storageDir);
    await local.putFile({ storageKey: "123-demo.zip", tempFilePath: tempSrc });

    assert.equal(await local.exists("123-demo.zip"), true);
    const meta = await local.stat("123-demo.zip");
    assert.equal(meta.exists, true);
    assert.equal(meta.sizeBytes, Buffer.byteLength("local-zip-bytes"));

    await local.deleteFile("123-demo.zip");
    assert.equal(await local.exists("123-demo.zip"), false);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("GridFsPrivateStorageProvider uploads, stats, streams private downloads, handles 404, and deletes", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pixelmart-gridfs-test-"));
  const tempFile = path.join(tempDir, "asset.zip");
  const payload = Buffer.from("PK-private-gridfs-digital-asset-content");
  fs.writeFileSync(tempFile, payload);
  const storageKey = "1797498232346-9fa3edd8-assignment-01-zip.zip";

  try {
    const { bucket, files } = createInMemoryGridFsBucket();
    const gridfs = new GridFsPrivateStorageProvider({
      bucketName: DEFAULT_GRIDFS_BUCKET_NAME,
      getBucket: () => bucket,
    });

    await gridfs.putFile({
      storageKey,
      tempFilePath: tempFile,
      contentType: "application/zip",
    });

    assert.equal(files.size, 1);
    assert.equal(await gridfs.exists(storageKey), true);
    const meta = await gridfs.stat(storageKey);
    assert.equal(meta.exists, true);
    assert.equal(meta.sizeBytes, payload.length);
    assert.equal(meta.contentType, "application/zip");

    const resStream = new PassThrough();
    const headers: Record<string, string> = {};
    const chunks: Buffer[] = [];
    resStream.on("data", (c) => chunks.push(Buffer.from(c)));
    const mockRes = Object.assign(resStream, {
      setHeader(name: string, val: string) {
        headers[name.toLowerCase()] = val;
      },
    }) as unknown as Response;

    await gridfs.sendDownload(mockRes, storageKey, 'my-"template".zip');

    assert.deepEqual(Buffer.concat(chunks), payload);
    assert.equal(headers["content-type"], "application/zip");
    assert.equal(headers["content-disposition"], 'attachment; filename="my-template.zip"');
    assert.equal(headers["cache-control"], "private, no-store");
    assert.equal(headers["x-content-type-options"], "nosniff");
    assert.equal(headers["content-length"], String(payload.length));

    await gridfs.deleteFile(storageKey);
    assert.equal(await gridfs.exists(storageKey), false);
    assert.equal(files.size, 0);

    // Missing file returns 404 before writing headers and deleteFile stays idempotent
    await assert.rejects(
      gridfs.sendDownload(mockRes, storageKey, "missing.zip"),
      (err: unknown) => err instanceof AppError && err.statusCode === 404
    );
    await gridfs.deleteFile(storageKey);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("GridFsPrivateStorageProvider deduplicates duplicate storageKeys and preserves existing on interrupted upload", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pixelmart-gridfs-dup-"));
  const v1Path = path.join(tempDir, "v1.zip");
  const v2Path = path.join(tempDir, "v2.zip");
  fs.writeFileSync(v1Path, "version-1-bytes");
  fs.writeFileSync(v2Path, "version-2-longer-bytes");
  const storageKey = "1797498232346-9fa3edd8-dup.zip";

  try {
    const { bucket, files, setFailNextUpload, getAbortedCount } = createInMemoryGridFsBucket();
    const gridfs = new GridFsPrivateStorageProvider({
      bucketName: DEFAULT_GRIDFS_BUCKET_NAME,
      getBucket: () => bucket,
    });

    await gridfs.putFile({ storageKey, tempFilePath: v1Path, contentType: "application/zip" });
    assert.equal(files.size, 1);

    // Interrupted upload must abort & preserve existing valid entry intact
    setFailNextUpload(true);
    await assert.rejects(
      gridfs.putFile({ storageKey, tempFilePath: v2Path, contentType: "application/zip" }),
      /Simulated GridFS chunk write interruption/
    );
    assert.equal(getAbortedCount(), 1);
    assert.equal(files.size, 1);
    assert.equal((await gridfs.stat(storageKey)).sizeBytes, Buffer.byteLength("version-1-bytes"));

    // Successful re-upload replaces older duplicate cleanly with 1 file entry remaining
    await gridfs.putFile({ storageKey, tempFilePath: v2Path, contentType: "application/zip" });
    assert.equal(files.size, 1);
    assert.equal(
      (await gridfs.stat(storageKey)).sizeBytes,
      Buffer.byteLength("version-2-longer-bytes")
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("resolveStorageDriver defaults to GridFS on read-only serverless runtimes", () => {
  assert.equal(resolveStorageDriver(undefined, false), "local");
  assert.equal(resolveStorageDriver("local", false), "local");
  assert.equal(resolveStorageDriver("gridfs", false), "gridfs");

  // Vercel/AWS Lambda do not allow writing into /var/task
  assert.equal(resolveStorageDriver(undefined, true), "gridfs");
  assert.equal(resolveStorageDriver("", true), "gridfs");
  assert.equal(resolveStorageDriver("local", true), "gridfs");
  assert.equal(resolveStorageDriver("gridfs", true), "gridfs");

  // Unknown values still reach getPrivateStorage() so configuration errors stay explicit
  assert.equal(resolveStorageDriver("s3", false), "s3");
});

test("sanitizeStorageKey and resolveGridFsBucketName reject invalid inputs", () => {
  for (const invalidKey of [
    "",
    "   ",
    ".",
    "..",
    "../secret.zip",
    "nested/secret.zip",
    "nested\\secret.zip",
    "bad\0key.zip",
  ]) {
    assert.throws(() => sanitizeStorageKey(invalidKey), /Invalid storage key/);
  }
  assert.equal(
    sanitizeStorageKey("1797498232346-9fa3edd8-assignment-01-zip.zip"),
    "1797498232346-9fa3edd8-assignment-01-zip.zip"
  );

  assert.equal(resolveGridFsBucketName(undefined), "privateAssets");
  assert.equal(resolveGridFsBucketName("customBucket"), "customBucket");
  assert.throws(() => resolveGridFsBucketName("bad/bucket"), /FATAL: GRIDFS_BUCKET_NAME/);

  const unreadyStorage = createGridFsStorageFromEnv();
  assert.throws(
    () => unreadyStorage.ensureReady(),
    (err: unknown) => err instanceof AppError && err.statusCode === 503
  );
});

test("persistAssetWithRollback deletes uploaded GridFS object and temp file on DB failure, and unlinks temp file on success", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pixelmart-gridfs-rollback-"));
  const failTemp = path.join(tempDir, "fail.zip");
  const okTemp = path.join(tempDir, "ok.zip");
  fs.writeFileSync(failTemp, "orphan-bytes");
  fs.writeFileSync(okTemp, "ok-bytes");

  try {
    const { bucket, files } = createInMemoryGridFsBucket();
    const gridfs = new GridFsPrivateStorageProvider({
      bucketName: DEFAULT_GRIDFS_BUCKET_NAME,
      getBucket: () => bucket,
    });

    await assert.rejects(
      persistAssetWithRollback({
        storage: gridfs,
        storageKey: "orphan-key.zip",
        tempFilePath: failTemp,
        persistFn: async () => {
          throw new Error("Simulated MongoDB write failure");
        },
      }),
      /Simulated MongoDB write failure/
    );

    assert.equal(files.size, 0);
    assert.equal(await gridfs.exists("orphan-key.zip"), false);
    assert.equal(fs.existsSync(failTemp), false);

    const saved = await persistAssetWithRollback({
      storage: gridfs,
      storageKey: "saved-key.zip",
      tempFilePath: okTemp,
      persistFn: async () => "created-doc",
    });

    assert.equal(saved, "created-doc");
    assert.equal(files.size, 1);
    assert.equal(await gridfs.exists("saved-key.zip"), true);
    assert.equal(fs.existsSync(okTemp), false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("connectDatabase fails explicitly when MONGODB_URI is missing", async () => {
  await assert.rejects(() => connectDatabase(""), /MONGODB_URI is not configured/);
  await assert.rejects(() => connectDatabase("   "), /MONGODB_URI is not configured/);
});

test("createServerInitializer treats disconnected result or connection errors as initialization failures", async () => {
  let initAuthCalls = 0;
  let seedCalls = 0;

  const disconnectedInitializer = createServerInitializer({
    async connectDatabase() {
      return { connected: false, reason: "MONGODB_URI is not configured" };
    },
    initAuth() {
      initAuthCalls += 1;
      return {};
    },
    async runStartupSeed() {
      seedCalls += 1;
    },
  });

  await assert.rejects(
    disconnectedInitializer.ensureInitialized(),
    /MONGODB_URI is not configured/
  );
  assert.equal(initAuthCalls, 0);
  assert.equal(seedCalls, 0);

  const failingInitializer = createServerInitializer({
    async connectDatabase() {
      throw new Error("Atlas socket timeout");
    },
    initAuth() {
      initAuthCalls += 1;
      return {};
    },
    async runStartupSeed() {
      seedCalls += 1;
    },
  });

  await assert.rejects(failingInitializer.ensureInitialized(), /Atlas socket timeout/);
  assert.equal(initAuthCalls, 0);
  assert.equal(seedCalls, 0);
});

test("createServerInitializer deduplicates concurrent failures/successes, retries after failure, and runs once", async () => {
  let connectAttempts = 0;
  let initAuthCalls = 0;
  let seedCalls = 0;
  let shouldFail = true;

  const initializer = createServerInitializer({
    async connectDatabase() {
      connectAttempts += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (shouldFail) {
        throw new Error("Transient MongoDB Atlas timeout");
      }
      return { connected: true, database: "pixelmart" };
    },
    initAuth() {
      initAuthCalls += 1;
      return {};
    },
    async runStartupSeed() {
      seedCalls += 1;
    },
  });

  const failedResults = await Promise.allSettled([
    initializer.ensureInitialized(),
    initializer.ensureInitialized(),
  ]);
  assert.equal(failedResults[0].status, "rejected");
  assert.equal(failedResults[1].status, "rejected");
  assert.equal(connectAttempts, 1);
  assert.equal(initAuthCalls, 0);
  assert.equal(seedCalls, 0);

  shouldFail = false;
  const [res1, res2, res3] = await Promise.all([
    initializer.ensureInitialized(),
    initializer.ensureInitialized(),
    initializer.ensureInitialized(),
  ]);
  assert.equal(res1.connected, true);
  assert.equal(res2.connected, true);
  assert.equal(res3.connected, true);
  assert.equal(connectAttempts, 2);
  assert.equal(initAuthCalls, 1);
  assert.equal(seedCalls, 1);

  await initializer.ensureInitialized();
  assert.equal(connectAttempts, 2);
  assert.equal(initAuthCalls, 1);
  assert.equal(seedCalls, 1);
});

test("API routes return HTTP 503 when MongoDB initialization fails and recover once healthy", async () => {
  let dbReady = false;
  let mode: "throw" | "disconnected" = "throw";

  const isolatedApp = createApp({
    ensureInitialized: async () => {
      if (!dbReady) {
        if (mode === "throw") {
          throw new Error("Simulated Atlas outage");
        }
        return { connected: false, reason: "MONGODB_URI is not configured" };
      }
      return { connected: true, database: "pixelmart" };
    },
  });

  const server = http.createServer(isolatedApp);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const dl503 = await fetch(
      `${baseUrl}/api/orders/507f1f77bcf86cd799439011/download/507f1f77bcf86cd799439012`
    );
    assert.equal(dl503.status, 503);

    const webhook503 = await fetch(`${baseUrl}/api/orders/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "evt_test_503" }),
    });
    assert.equal(webhook503.status, 503);

    mode = "disconnected";
    const ai503 = await fetch(`${baseUrl}/api/ai/assistant`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Hello" }),
    });
    assert.equal(ai503.status, 503);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);

    dbReady = true;
    const recoveredDl = await fetch(
      `${baseUrl}/api/orders/507f1f77bcf86cd799439011/download/507f1f77bcf86cd799439012`
    );
    assert.equal(recoveredDl.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("upload limit defaults to 4 MB with multipart overhead reservation", () => {
  assert.equal(DEFAULT_MAX_UPLOAD_MB, 4);
  assert.equal(resolveMaxUploadMb(undefined), 4);
  assert.equal(resolveMaxUploadMb("invalid"), 4);
  assert.equal(resolveMaxUploadMb("4"), 4);
  assert.ok(
    DEFAULT_MAX_UPLOAD_MB * 1024 * 1024 + MULTIPART_FIELD_OVERHEAD_BYTES < 4.5 * 1024 * 1024
  );
});

test("private download strictly enforces 401 and Stripe webhook verifies raw JSON Buffer body", async () => {
  const prevStripeKey = env.stripeSecretKey;
  const prevWebhookSecret = env.stripeWebhookSecret;
  if (!env.stripeSecretKey || env.stripeSecretKey.includes("your_stripe")) {
    env.stripeSecretKey = "sk_test_pixelmart_unit_isolated";
  }
  const testWebhookSecret = "whsec_pixelmart_unit_isolated";
  env.stripeWebhookSecret = testWebhookSecret;

  const isolatedApp = createApp({
    ensureInitialized: async () => ({ connected: true, database: "pixelmart" }),
  });
  const server = http.createServer(isolatedApp);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const dlRes = await fetch(
      `${baseUrl}/api/orders/507f1f77bcf86cd799439011/download/507f1f77bcf86cd799439012`
    );
    assert.equal(dlRes.status, 401);

    const missingSigRes = await fetch(`${baseUrl}/api/orders/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "evt_test_123", type: "ping" }),
    });
    assert.equal(missingSigRes.status, 400);

    const badSigRes = await fetch(`${baseUrl}/api/orders/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": "t=12345,v1=invalid",
      },
      body: JSON.stringify({ id: "evt_test_bad", type: "ping" }),
    });
    assert.ok(badSigRes.status === 400 || badSigRes.status === 500);

    const rawPayload = JSON.stringify({
      id: "evt_test_valid_ping",
      object: "event",
      type: "ping",
      data: { object: {} },
    });
    const validSig = Stripe.webhooks.generateTestHeaderString({
      payload: rawPayload,
      secret: testWebhookSecret,
    });
    const validWebhookRes = await fetch(`${baseUrl}/api/orders/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": validSig,
      },
      body: rawPayload,
    });
    assert.equal(validWebhookRes.status, 200);
    const body = (await validWebhookRes.json()) as { received?: boolean };
    assert.equal(body.received, true);
  } finally {
    env.stripeSecretKey = prevStripeKey;
    env.stripeWebhookSecret = prevWebhookSecret;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
