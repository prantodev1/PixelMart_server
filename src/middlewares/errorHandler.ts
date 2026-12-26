import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import multer from "multer";
import { env } from "../config/env.js";

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly isOperational: boolean;

  constructor(message: string, statusCode = 500, isOperational = true) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404));
}

export function errorHandler(
  err: Error | AppError | multer.MulterError,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  void _next;
  if (res.headersSent) {
    res.destroy(err);
    return;
  }

  let statusCode = err instanceof AppError ? err.statusCode : 500;
  let message = err.message || "Internal Server Error";

  if (err instanceof multer.MulterError) {
    statusCode = 400;
    if (err.code === "LIMIT_FILE_SIZE") {
      message = `File exceeds maximum allowed upload size of ${env.maxUploadMb}MB.`;
    } else if (err.code === "LIMIT_FIELD_VALUE" || err.code === "LIMIT_FIELD_COUNT") {
      message = "Form metadata exceeds allowed multipart upload limits.";
    }
  } else if (err instanceof mongoose.Error.CastError) {
    statusCode = 400;
    message = err.path
      ? `Invalid value provided for ${err.path}.`
      : "Invalid identifier provided.";
  } else if (err instanceof mongoose.Error.ValidationError) {
    statusCode = 400;
    const firstError = Object.values(err.errors)[0];
    message = firstError?.message || "Validation failed.";
  } else if ((err as { code?: number }).code === 11000) {
    statusCode = 409;
    message = "A record with these details already exists.";
  }

  const requestId = (res.locals as { requestId?: string } | undefined)?.requestId;

  res.status(statusCode).json({
    success: false,
    message,
    ...(requestId && { requestId }),
    ...(env.nodeEnv === "development" && { stack: err.stack }),
  });
}
