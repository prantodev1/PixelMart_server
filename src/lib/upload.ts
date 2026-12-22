import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import multer from "multer";
import { env } from "../config/env.js";
import { AppError } from "../middlewares/errorHandler.js";
import { getPrivateStorage } from "./storage.js";

export const PRIVATE_STORAGE_DIR = env.privateStorageDir;

// Reserve ~512 KB for multipart headers/fields beneath Vercel's 4.5 MB request body cap
export const MULTIPART_FIELD_OVERHEAD_BYTES = 256 * 1024;

export const ALLOWED_PRODUCT_EXTENSIONS = new Set([
  ".zip",
  ".pdf",
  ".fig",
  ".sketch",
  ".psd",
  ".ai",
  ".svg",
  ".pptx",
  ".docx",
  ".epub",
  ".json",
  ".gz",
]);

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function resolvePrivateFilePath(storageKey: string): string {
  return getPrivateStorage().resolvePath(storageKey);
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    try {
      if (env.storageDriver !== "local") {
        cb(null, os.tmpdir());
        return;
      }
      getPrivateStorage().ensureReady();
      cb(null, PRIVATE_STORAGE_DIR);
    } catch (err) {
      cb(err as Error, os.tmpdir());
    }
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const base =
      path
        .basename(file.originalname, ext)
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .slice(0, 40) || "asset";
    const unique = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${base}${ext}`;
    cb(null, unique);
  },
});

export const uploadDigitalAsset = multer({
  storage,
  limits: {
    fileSize: env.maxUploadMb * 1024 * 1024,
    fieldSize: MULTIPART_FIELD_OVERHEAD_BYTES,
    fields: 30,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_PRODUCT_EXTENSIONS.has(ext)) {
      cb(
        new AppError(
          `Unsupported file type (${ext || "unknown"}). Allowed: ${Array.from(ALLOWED_PRODUCT_EXTENSIONS).join(", ")}`,
          400
        )
      );
      return;
    }
    cb(null, true);
  },
});
