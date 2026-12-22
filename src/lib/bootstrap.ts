import mongoose from "mongoose";
import { connectDatabase, type DatabaseConnectionResult } from "../config/db.js";
import { runStartupSeed } from "../config/seed.js";
import { AppError } from "../middlewares/errorHandler.js";
import { initAuth } from "./auth.js";

export interface ServerBootstrapDeps {
  connectDatabase: () => Promise<DatabaseConnectionResult>;
  initAuth: () => unknown;
  runStartupSeed: () => Promise<void>;
  isConnectionReady?: () => boolean;
}

const defaultDeps: ServerBootstrapDeps = {
  connectDatabase,
  initAuth,
  runStartupSeed,
  isConnectionReady: () => mongoose.connection.readyState === 1,
};

/**
 * Creates a lazy, concurrency-safe initializer that recovers automatically if startup fails.
 */
export function createServerInitializer(deps: ServerBootstrapDeps = defaultDeps) {
  let initialized = false;
  let inFlightPromise: Promise<DatabaseConnectionResult> | null = null;
  let lastResult: DatabaseConnectionResult = { connected: false };

  async function ensureInitialized(): Promise<DatabaseConnectionResult> {
    const connectionReady = deps.isConnectionReady ? deps.isConnectionReady() : true;
    if (initialized && lastResult.connected && connectionReady) {
      return lastResult;
    }

    if (inFlightPromise) {
      return inFlightPromise;
    }

    inFlightPromise = (async () => {
      try {
        const dbResult = await deps.connectDatabase();
        if (!dbResult.connected) {
          throw new AppError(
            dbResult.reason ||
              "Service temporarily unavailable (database connection failed).",
            503
          );
        }
        deps.initAuth();
        await deps.runStartupSeed();
        initialized = true;
        lastResult = dbResult;
        return dbResult;
      } catch (error) {
        initialized = false;
        lastResult = {
          connected: false,
          reason: error instanceof Error ? error.message : "Initialization failed",
        };
        throw error;
      } finally {
        inFlightPromise = null;
      }
    })();

    return inFlightPromise;
  }

  function reset(): void {
    initialized = false;
    inFlightPromise = null;
    lastResult = { connected: false };
  }

  return { ensureInitialized, reset };
}

const defaultInitializer = createServerInitializer();

export const ensureServerInitialized = defaultInitializer.ensureInitialized;
