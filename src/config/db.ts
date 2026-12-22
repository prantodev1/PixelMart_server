import mongoose from "mongoose";
import { env } from "./env.js";
import { AppError } from "../middlewares/errorHandler.js";

const READY_STATE_LABELS: Record<number, string> = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

export interface DatabaseConnectionResult {
  connected: boolean;
  database?: string;
  reason?: string;
}

let pendingConnectPromise: Promise<DatabaseConnectionResult> | null = null;

export function getActiveDatabaseName(): string {
  return mongoose.connection.name || env.mongodbDbName;
}

export function getDatabaseStatus() {
  const readyState = mongoose.connection.readyState;
  return {
    configured: Boolean(env.mongodbUri),
    database: getActiveDatabaseName(),
    status: READY_STATE_LABELS[readyState] ?? "unknown",
  };
}

/**
 * Connects to MongoDB once and reuses the active or in-flight connection across warm serverless invocations.
 */
export async function connectDatabase(
  rawUri: string = env.mongodbUri
): Promise<DatabaseConnectionResult> {
  const mongoUri = rawUri.trim();
  if (!mongoUri) {
    pendingConnectPromise = null;
    throw new AppError(
      "Service temporarily unavailable (MONGODB_URI is not configured).",
      503
    );
  }

  if (mongoose.connection.readyState === 1) {
    return { connected: true, database: getActiveDatabaseName() };
  }

  if (pendingConnectPromise) {
    return pendingConnectPromise;
  }

  pendingConnectPromise = mongoose
    .connect(mongoUri, {
      dbName: env.mongodbDbName,
      serverSelectionTimeoutMS: 5000,
    })
    .then(() => ({
      connected: true,
      database: getActiveDatabaseName(),
    }))
    .catch((error) => {
      const message =
        error instanceof Error ? error.message : "Database connection failed";
      throw new AppError(`Service temporarily unavailable (${message}).`, 503);
    })
    .finally(() => {
      pendingConnectPromise = null;
    });

  return pendingConnectPromise;
}

export async function disconnectDatabase(): Promise<void> {
  pendingConnectPromise = null;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}
