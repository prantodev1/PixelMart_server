import app from "./app.js";
import { disconnectDatabase } from "./config/db.js";
import { env } from "./config/env.js";
import { ensureServerInitialized } from "./lib/bootstrap.js";

async function startServer(): Promise<void> {
  try {
    const dbResult = await ensureServerInitialized();
    if (dbResult.connected) {
      console.log(
        `MongoDB connected successfully (database: ${dbResult.database ?? env.mongodbDbName}).`
      );
    } else {
      console.warn(`MongoDB connection skipped: ${dbResult.reason}`);
    }
  } catch (error) {
    console.error("MongoDB connection failed during startup:", error);
  }

  const server = app.listen(env.port, () => {
    console.log(`PixelMart server listening on http://localhost:${env.port}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`${signal} received. Shutting down gracefully...`);
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

if (!process.env.VERCEL) {
  void startServer();
}
