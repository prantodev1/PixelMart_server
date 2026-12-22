import fs from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Response } from "express";
import { GridFSBucket, type Db, type ObjectId } from "mongodb";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { AppError } from "../middlewares/errorHandler.js";

export interface StoredFileMeta {
  exists: boolean;
  sizeBytes?: number;
  contentType?: string;
}

export interface PrivateStorageProvider {
  readonly driver: string;
  ensureReady: () => void;
  resolvePath: (storageKey: string) => string;
  putFile: (params: {
    storageKey: string;
    tempFilePath: string;
    contentType?: string;
  }) => Promise<void>;
  exists: (storageKey: string) => Promise<boolean>;
  stat: (storageKey: string) => Promise<StoredFileMeta>;
  sendDownload: (
    res: Response,
    storageKey: string,
    downloadFileName: string
  ) => Promise<void>;
  deleteFile: (storageKey: string) => Promise<void>;
}

export interface GridFsFileDoc {
  _id: ObjectId;
  filename: string;
  length: number;
  uploadDate?: Date;
  metadata?: Record<string, unknown>;
}

export interface GridFsUploadStreamLike extends Writable {
  id: ObjectId;
  abort?: () => Promise<void>;
}

export interface GridFsCursorLike {
  sort: (sort: Record<string, 1 | -1>) => GridFsCursorLike;
  limit: (value: number) => GridFsCursorLike;
  toArray: () => Promise<GridFSFileLike[]>;
}

export type GridFSFileLike = GridFsFileDoc;

export interface GridFsBucketLike {
  openUploadStream: (
    filename: string,
    options?: { metadata?: Record<string, unknown> }
  ) => GridFsUploadStreamLike;
  openDownloadStream: (id: ObjectId) => Readable;
  find: (filter?: Record<string, unknown>) => GridFsCursorLike;
  delete: (id: ObjectId) => Promise<void>;
}

/**
 * Validates a persisted storageKey against path traversal, nested directory separators, and null bytes.
 */
export function sanitizeStorageKey(storageKey: string): string {
  const trimmed = (storageKey || "").trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0")
  ) {
    throw new AppError("Invalid storage key.", 400);
  }
  return trimmed;
}

function isGridFsNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const msg = "message" in err ? String((err as { message?: unknown }).message) : "";
  return msg.includes("FileNotFound") || msg.includes("File not found");
}

export class LocalPrivateStorageProvider implements PrivateStorageProvider {
  public readonly driver = "local";
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  public ensureReady(): void {
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  public resolvePath(storageKey: string): string {
    this.ensureReady();
    const safeName = path.basename(storageKey);
    if (!safeName || safeName === "." || safeName === "..") {
      throw new AppError("Invalid storage key.", 400);
    }
    const resolved = path.resolve(this.baseDir, safeName);
    if (!resolved.startsWith(this.baseDir + path.sep) && resolved !== this.baseDir) {
      throw new AppError("Invalid storage key path.", 400);
    }
    return resolved;
  }

  public async putFile(params: {
    storageKey: string;
    tempFilePath: string;
  }): Promise<void> {
    const destPath = this.resolvePath(sanitizeStorageKey(params.storageKey));
    const sourcePath = path.resolve(params.tempFilePath);
    if (sourcePath === destPath) {
      return;
    }
    await fs.promises.copyFile(sourcePath, destPath);
  }

  public async stat(storageKey: string): Promise<StoredFileMeta> {
    const filePath = this.resolvePath(storageKey);
    try {
      const info = await fs.promises.stat(filePath);
      return {
        exists: info.isFile(),
        sizeBytes: info.size,
      };
    } catch {
      return { exists: false };
    }
  }

  public async exists(storageKey: string): Promise<boolean> {
    const filePath = this.resolvePath(storageKey);
    return fs.existsSync(filePath);
  }

  public async sendDownload(
    res: Response,
    storageKey: string,
    downloadFileName: string
  ): Promise<void> {
    const filePath = this.resolvePath(storageKey);
    if (!fs.existsSync(filePath)) {
      throw new AppError("Stored digital file is unavailable on the server.", 404);
    }
    const safeDownloadName = path.basename(downloadFileName) || "pixelmart-asset";
    await new Promise<void>((resolve, reject) => {
      res.download(filePath, safeDownloadName, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  public async deleteFile(storageKey: string): Promise<void> {
    if (!storageKey) return;
    const filePath = this.resolvePath(storageKey);
    await fs.promises.unlink(filePath).catch(() => {});
  }
}

export interface GridFsStorageOptions {
  bucketName: string;
  getBucket: () => GridFsBucketLike;
  onBeforeReadyCheck?: () => void;
}

export class GridFsPrivateStorageProvider implements PrivateStorageProvider {
  public readonly driver = "gridfs";
  private readonly bucketName: string;
  private readonly getBucketFn: () => GridFsBucketLike;
  private readonly onBeforeReadyCheck?: () => void;

  constructor(options: GridFsStorageOptions) {
    if (!options.bucketName.trim()) {
      throw new AppError("GridFS bucket name is not configured.", 503);
    }
    this.bucketName = options.bucketName.trim();
    this.getBucketFn = options.getBucket;
    this.onBeforeReadyCheck = options.onBeforeReadyCheck;
  }

  public ensureReady(): void {
    if (this.onBeforeReadyCheck) {
      this.onBeforeReadyCheck();
      return;
    }
    if (!this.bucketName) {
      throw new AppError("GridFS bucket is not configured.", 503);
    }
  }

  public resolvePath(): string {
    throw new AppError(
      "Local filesystem path resolution is unavailable when STORAGE_DRIVER=gridfs.",
      400
    );
  }

  private getBucket(): GridFsBucketLike {
    this.ensureReady();
    return this.getBucketFn();
  }

  private async findLatestFile(cleanKey: string): Promise<GridFsFileDoc | null> {
    const bucket = this.getBucket();
    const docs = await bucket
      .find({ filename: cleanKey })
      .sort({ uploadDate: -1 })
      .limit(1)
      .toArray();
    return docs[0] ?? null;
  }

  public async putFile(params: {
    storageKey: string;
    tempFilePath: string;
    contentType?: string;
  }): Promise<void> {
    const cleanKey = sanitizeStorageKey(params.storageKey);
    const bucket = this.getBucket();
    const existingDocs = await bucket.find({ filename: cleanKey }).toArray();

    const sourceStream = fs.createReadStream(params.tempFilePath);
    const uploadStream = bucket.openUploadStream(cleanKey, {
      metadata: {
        contentType: params.contentType || "application/octet-stream",
        storageKey: cleanKey,
      },
    });

    try {
      await pipeline(sourceStream, uploadStream);
    } catch (error) {
      sourceStream.destroy();
      if (typeof uploadStream.abort === "function") {
        await uploadStream.abort().catch(() => {});
      }
      await bucket.delete(uploadStream.id).catch(() => {});
      throw error;
    }

    // Remove older entries sharing this storageKey only after the replacement finishes cleanly
    for (const oldDoc of existingDocs) {
      if (String(oldDoc._id) !== String(uploadStream.id)) {
        await bucket.delete(oldDoc._id).catch(() => {});
      }
    }
  }

  public async stat(storageKey: string): Promise<StoredFileMeta> {
    const cleanKey = sanitizeStorageKey(storageKey);
    const doc = await this.findLatestFile(cleanKey);
    if (!doc) {
      return { exists: false };
    }
    const contentType =
      typeof doc.metadata?.contentType === "string"
        ? doc.metadata.contentType
        : undefined;
    return {
      exists: true,
      sizeBytes: typeof doc.length === "number" ? doc.length : undefined,
      contentType,
    };
  }

  public async exists(storageKey: string): Promise<boolean> {
    const meta = await this.stat(storageKey);
    return meta.exists;
  }

  public async sendDownload(
    res: Response,
    storageKey: string,
    downloadFileName: string
  ): Promise<void> {
    const cleanKey = sanitizeStorageKey(storageKey);
    const bucket = this.getBucket();
    const doc = await this.findLatestFile(cleanKey);
    if (!doc) {
      throw new AppError("Stored digital file is unavailable on private storage.", 404);
    }

    const safeDownloadName =
      path.basename(downloadFileName).replace(/["\r\n]/g, "") || "pixelmart-asset";
    const contentType =
      (typeof doc.metadata?.contentType === "string" && doc.metadata.contentType) ||
      "application/octet-stream";

    let downloadStream: Readable;
    try {
      downloadStream = bucket.openDownloadStream(doc._id);
    } catch (err) {
      if (isGridFsNotFoundError(err)) {
        throw new AppError("Stored digital file is unavailable on private storage.", 404);
      }
      throw err;
    }

    res.setHeader("Content-Type", contentType);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${safeDownloadName}"`
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (typeof doc.length === "number" && doc.length >= 0) {
      res.setHeader("Content-Length", String(doc.length));
    }

    await pipeline(downloadStream, res);
  }

  public async deleteFile(storageKey: string): Promise<void> {
    if (!storageKey) return;
    const cleanKey = sanitizeStorageKey(storageKey);
    const bucket = this.getBucket();
    const docs = await bucket.find({ filename: cleanKey }).toArray();
    for (const doc of docs) {
      try {
        await bucket.delete(doc._id);
      } catch (err) {
        if (!isGridFsNotFoundError(err)) {
          throw err;
        }
      }
    }
  }
}

export function createGridFsStorageFromEnv(
  customBucket?: GridFsBucketLike
): GridFsPrivateStorageProvider {
  let cachedDb: Db | null = null;
  let cachedBucket: GridFsBucketLike | null = customBucket ?? null;

  return new GridFsPrivateStorageProvider({
    bucketName: env.gridfsBucketName,
    onBeforeReadyCheck: customBucket
      ? undefined
      : () => {
          if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
            throw new AppError(
              "Private GridFS storage unavailable (MongoDB is not connected).",
              503
            );
          }
        },
    getBucket: () => {
      if (customBucket) {
        return customBucket;
      }
      const activeDb = mongoose.connection.db as unknown as Db | undefined;
      if (mongoose.connection.readyState !== 1 || !activeDb) {
        throw new AppError(
          "Private GridFS storage unavailable (MongoDB is not connected).",
          503
        );
      }
      if (!cachedBucket || cachedDb !== activeDb) {
        cachedDb = activeDb;
        cachedBucket = new GridFSBucket(activeDb, {
          bucketName: env.gridfsBucketName,
        }) as unknown as GridFsBucketLike;
      }
      return cachedBucket;
    },
  });
}

let cachedStorage: PrivateStorageProvider | null = null;

export function getPrivateStorage(): PrivateStorageProvider {
  if (env.storageDriver === "gridfs") {
    if (!cachedStorage || cachedStorage.driver !== "gridfs") {
      cachedStorage = createGridFsStorageFromEnv();
    }
    return cachedStorage;
  }

  if (env.storageDriver !== "local") {
    throw new AppError(
      `Unsupported STORAGE_DRIVER="${env.storageDriver}". Use "local" or "gridfs".`,
      503
    );
  }

  if (!cachedStorage || cachedStorage.driver !== "local") {
    cachedStorage = new LocalPrivateStorageProvider(env.privateStorageDir);
  }
  return cachedStorage;
}

export async function cleanupUploadedTempFile(
  filePath: string | undefined,
  keepLocalFile: boolean
): Promise<void> {
  if (!filePath || keepLocalFile) {
    return;
  }
  await fs.promises.unlink(filePath).catch(() => {});
}

/**
 * Uploads a temp file to the active PrivateStorageProvider, executes persistFn,
 * and cleans up both temp files and orphaned remote/GridFS objects if persistence fails.
 */
export async function persistAssetWithRollback<T>(params: {
  storage: PrivateStorageProvider;
  storageKey: string;
  tempFilePath: string;
  contentType?: string;
  persistFn: () => Promise<T>;
}): Promise<T> {
  const { storage, storageKey, tempFilePath, contentType, persistFn } = params;
  let uploadedToStorage = false;
  let persisted = false;

  try {
    await storage.putFile({
      storageKey,
      tempFilePath,
      contentType,
    });
    uploadedToStorage = true;
    const result = await persistFn();
    persisted = true;
    return result;
  } catch (error) {
    if (uploadedToStorage && !persisted) {
      await storage.deleteFile(storageKey).catch(() => {});
    }
    throw error;
  } finally {
    const keepLocalFile = storage.driver === "local" && persisted;
    await cleanupUploadedTempFile(tempFilePath, keepLocalFile);
  }
}
