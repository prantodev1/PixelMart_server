import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { toNodeHandler } from "better-auth/node";
import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Application, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import helmetImport, { type HelmetOptions } from "helmet";
import type { DatabaseConnectionResult } from "./config/db.js";
import { env } from "./config/env.js";
import { getAuth } from "./lib/auth.js";
import { ensureServerInitialized } from "./lib/bootstrap.js";
import { AppError, errorHandler, notFoundHandler } from "./middlewares/errorHandler.js";
import adminRouter from "./routes/admin.route.js";
import aiRouter from "./routes/ai.route.js";
import categoriesRouter from "./routes/categories.route.js";
import dashboardRouter from "./routes/dashboard.route.js";
import healthRouter from "./routes/health.route.js";
import ordersRouter, { stripeWebhookHandler } from "./routes/orders.route.js";
import productsRouter, { sellerProductsRouter } from "./routes/products.route.js";
import reviewsRouter from "./routes/reviews.route.js";
import usersRouter from "./routes/users.route.js";
import wishlistRouter from "./routes/wishlist.route.js";

type HelmetFactory = (
  options?: Readonly<HelmetOptions>
) => (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void;

// Unwrap CJS/ESM default shapes so @vercel/node TypeScript checks (which resolve .d.cts) and tsc both see a callable fn.
const helmet: HelmetFactory =
  typeof helmetImport === "function"
    ? helmetImport
    : (helmetImport as { default: HelmetFactory }).default;

export interface CreateAppOptions {
  ensureInitialized?: () => Promise<DatabaseConnectionResult>;
}

export function createApp(options: CreateAppOptions = {}): Application {
  const initializeServer = options.ensureInitialized ?? ensureServerInitialized;
  const app: Application = express();

  app.set("trust proxy", 1);

  // Attach a server-generated correlation ID to every request/response so
  // errors and logs can be traced without trusting client-supplied values.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);
    next();
  });

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    })
  );
  app.use(
    cors({
      origin: (
        origin: string | undefined,
        callback: (err: Error | null, allow?: boolean) => void
      ) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        const normalized = origin.trim().replace(/\/+$/, "");
        callback(null, env.corsOrigins.includes(normalized));
      },
      credentials: true,
      methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "X-Request-Id"],
      exposedHeaders: ["Content-Disposition", "X-Request-Id"],
    })
  );

  // Authenticated and account-related API responses must never be cached by
  // browsers or intermediary proxies. Individual handlers may add stricter
  // headers (for example the CSV export endpoint).
  const noStoreApiPrefixes = [
    "/auth",
    "/users",
    "/orders",
    "/wishlist",
    "/dashboard",
    "/admin",
    "/seller",
    "/ai",
  ];
  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    const isNoStore = noStoreApiPrefixes.some(
      (prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`)
    );
    if (isNoStore) {
      res.setHeader("Cache-Control", "private, no-store, max-age=0");
    }
    next();
  });

  const apiRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 400,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.path === "/health",
    message: {
      success: false,
      message: "Too many requests from this IP. Please try again later.",
    },
  });

  app.use("/api", apiRateLimiter);

  // Payment initiation/verification endpoints get a tighter per-IP budget than
  // general API traffic to limit card-testing and checkout abuse.
  const paymentRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: "Too many payment requests from this IP. Please try again later.",
    },
  });
  app.use("/api/orders/checkout", paymentRateLimiter);
  app.use("/api/orders/verify-payment", paymentRateLimiter);
  app.use("/api/orders/cancel", paymentRateLimiter);

  // Lazily initialize MongoDB, Better Auth, and default categories on cold start without touching request streams
  app.use("/api", async (req: Request, _res: Response, next: NextFunction) => {
    if (req.path === "/health") {
      await initializeServer().catch(() => {});
      next();
      return;
    }
    try {
      const initResult = await initializeServer();
      if (!initResult.connected) {
        next(
          new AppError(
            initResult.reason ||
              "Service temporarily unavailable (database connection failed).",
            503
          )
        );
        return;
      }
      next();
    } catch (error) {
      if (error instanceof AppError) {
        next(error);
        return;
      }
      next(
        new AppError(
          "Service temporarily unavailable (database connection failed).",
          503
        )
      );
    }
  });

  app.use("/health", async (_req: Request, _res: Response, next: NextFunction) => {
    await initializeServer().catch(() => {});
    next();
  });

  // Stripe webhook must receive raw Buffer body before express.json()
  app.post(
    "/api/orders/webhook",
    express.raw({ type: "application/json" }),
    stripeWebhookHandler
  );

  // Mount Better Auth handler before express.json() so raw request streams remain intact
  app.all("/api/auth/*splat", (req: Request, res: Response, next: NextFunction) => {
    const auth = getAuth();
    if (!auth) {
      res.status(503).json({
        success: false,
        message: "Authentication service unavailable (database not connected).",
      });
      return;
    }
    void toNodeHandler(auth)(req, res).catch(next);
  });

  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());

  app.get("/", (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      message: "PixelMart API Server",
    });
  });

  app.use("/health", healthRouter);
  app.use("/api/health", healthRouter);

  app.use("/api/users", usersRouter);
  app.use("/api/categories", categoriesRouter);
  app.use("/api/products", productsRouter);
  app.use("/api/seller/products", sellerProductsRouter);
  app.use("/api/orders", ordersRouter);
  app.use("/api/wishlist", wishlistRouter);
  app.use("/api/reviews", reviewsRouter);
  app.use("/api/dashboard", dashboardRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/ai", aiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app: Application = createApp();

export default app;
