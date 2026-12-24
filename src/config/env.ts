import dotenv from "dotenv";
import path from "node:path";

// Never load local development secrets into the test runner; tests must stay isolated and fast.
const isTestRuntime =
  process.env.NODE_ENV === "test" ||
  Boolean(process.env.NODE_TEST_CONTEXT) ||
  process.argv.includes("--test") ||
  process.execArgv.some((arg) => arg === "--test" || arg.startsWith("--test-"));
if (!isTestRuntime) {
  dotenv.config();
}

const DEV_FALLBACK_AUTH_SECRET =
  "pixelmart-dev-only-secret-do-not-use-in-production-32ch";
export const DEFAULT_MONGODB_DB_NAME = "pixelmart";
export const DEFAULT_MAX_UPLOAD_MB = 4;
export const DEFAULT_GRIDFS_BUCKET_NAME = "privateAssets";

export function resolveMongoDbName(rawDbName?: string): string {
  const target = rawDbName?.trim() || DEFAULT_MONGODB_DB_NAME;

  if (target === "test" || target === "admin" || target === "local") {
    throw new Error(
      `FATAL: MONGODB_DB_NAME cannot target reserved database "${target}". Use "${DEFAULT_MONGODB_DB_NAME}" or an application-specific database name.`
    );
  }

  if (/[/\\.\s"$*<>:|?]/.test(target)) {
    throw new Error(
      `FATAL: MONGODB_DB_NAME "${target}" contains invalid MongoDB database name characters.`
    );
  }

  return target;
}

export function normalizeUrl(raw: string | undefined, fallback: string): string {
  const value = raw?.trim() || fallback;
  return value.replace(/\/+$/, "");
}

export function resolveBetterAuthSecret(params: {
  nodeEnv: string;
  rawSecret?: string;
}): string {
  const trimmed = params.rawSecret?.trim() || "";
  const isProd = params.nodeEnv === "production";

  if (isProd) {
    if (
      !trimmed ||
      trimmed.length < 32 ||
      trimmed === DEV_FALLBACK_AUTH_SECRET ||
      trimmed.includes("replace-with")
    ) {
      throw new Error(
        "FATAL: BETTER_AUTH_SECRET must be set to a strong random string (at least 32 characters) in production."
      );
    }
    return trimmed;
  }

  return trimmed || DEV_FALLBACK_AUTH_SECRET;
}

export function resolveDnsServers(rawValue?: string): string[] {
  return Array.from(
    new Set(
      (rawValue ?? "")
        .split(",")
        .map((server) => server.trim())
        .filter(Boolean)
    )
  );
}

export function resolveMaxUploadMb(rawValue?: string): number {
  const parsed = Number(rawValue ?? DEFAULT_MAX_UPLOAD_MB);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_MAX_UPLOAD_MB;
  }
  return parsed;
}

export function resolveGridFsBucketName(rawValue?: string): string {
  const trimmed = (rawValue?.trim() || DEFAULT_GRIDFS_BUCKET_NAME).replace(/\.+$/, "");
  if (!trimmed || /[/\\.\s"$*<>:|?\0]/.test(trimmed)) {
    throw new Error(
      `FATAL: GRIDFS_BUCKET_NAME "${rawValue ?? ""}" contains invalid characters.`
    );
  }
  return trimmed;
}

export function resolveStorageDriver(
  rawDriver?: string,
  isServerlessReadOnlyRuntime = false
): string {
  const normalized = rawDriver?.trim().toLowerCase() || "";
  if (normalized === "gridfs") {
    return "gridfs";
  }
  if (normalized && normalized !== "local") {
    return normalized;
  }
  // Vercel/Lambda runtimes mount the project directory read-only (/var/task),
  // so default to (and never allow local disk storage on) serverless deployments.
  return isServerlessReadOnlyRuntime ? "gridfs" : "local";
}

export function resolveBooleanFlag(
  rawValue: string | undefined,
  fallback: boolean
): boolean {
  const normalized = rawValue?.trim().toLowerCase();
  if (!normalized) {
    return fallback;
  }
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return fallback;
}

const nodeEnv = process.env.NODE_ENV ?? "development";
const parsedPort = Number(process.env.PORT ?? 5000);
const clientUrl = normalizeUrl(process.env.CLIENT_URL, "http://localhost:3000");
const isServerlessReadOnlyRuntime = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
);

export function resolveCorsOrigins(
  rawClientUrl: string,
  rawCorsOrigins?: string
): string[] {
  const origins = [
    normalizeUrl(rawClientUrl, "http://localhost:3000"),
    ...(rawCorsOrigins?.split(",") ?? []),
  ]
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return Array.from(new Set(origins));
}

export const env = {
  port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 5000,
  nodeEnv,
  clientUrl,
  corsOrigins: resolveCorsOrigins(clientUrl, process.env.CORS_ORIGINS),
  mongodbUri: process.env.MONGODB_URI?.trim() || "",
  mongodbDbName: resolveMongoDbName(process.env.MONGODB_DB_NAME),
  betterAuthSecret: resolveBetterAuthSecret({
    nodeEnv,
    rawSecret: process.env.BETTER_AUTH_SECRET,
  }),
  betterAuthUrl: normalizeUrl(process.env.BETTER_AUTH_URL, "http://localhost:5000"),
  googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || "",
  stripeSecretKey: process.env.STRIPE_SECRET_KEY?.trim() || "",
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET?.trim() || "",
  aiApiKey: process.env.AI_API_KEY?.trim() || "",
  storageDriver: resolveStorageDriver(
    process.env.STORAGE_DRIVER,
    isServerlessReadOnlyRuntime
  ) as "local" | "gridfs",
  privateStorageDir: path.resolve(
    process.env.PRIVATE_STORAGE_DIR?.trim() ||
      path.join(process.cwd(), "storage", "private-files")
  ),
  gridfsBucketName: resolveGridFsBucketName(process.env.GRIDFS_BUCKET_NAME),
  maxUploadMb: resolveMaxUploadMb(process.env.MAX_UPLOAD_MB),
  businessName: process.env.BUSINESS_NAME?.trim() || "PixelMart",
  businessAddress:
    process.env.BUSINESS_ADDRESS?.trim() ||
    "PixelMart Digital Marketplace, Online Store",
  supportEmail: process.env.SUPPORT_EMAIL?.trim() || "support@pixelmart.com",
  supportPhone: process.env.SUPPORT_PHONE?.trim() || "",
  seedAdminEmail: process.env.SEED_ADMIN_EMAIL?.trim() || "",
  seedAdminPassword: process.env.SEED_ADMIN_PASSWORD?.trim() || "",
  seedDemoProducts: resolveBooleanFlag(
    process.env.SEED_DEMO_PRODUCTS,
    nodeEnv === "development" && !isTestRuntime
  ),
};
