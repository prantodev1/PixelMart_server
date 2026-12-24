import { APIError, betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { jwt } from "better-auth/plugins";
import type { Db, MongoClient } from "mongodb";
import mongoose from "mongoose";
import { getActiveDatabaseName } from "../config/db.js";
import { env } from "../config/env.js";
import { UserModel } from "../models/User.model.js";

/**
 * Resolves Google OAuth config from runtime environment variables.
 * Reads process.env at auth initialization time (not just module load) so
 * credentials injected by the runtime or edited before restart are honored.
 */
export function resolveGoogleSocialProvider() {
  const clientId = (process.env.GOOGLE_CLIENT_ID?.trim() || env.googleClientId || "").trim();
  const clientSecret = (
    process.env.GOOGLE_CLIENT_SECRET?.trim() || env.googleClientSecret || ""
  ).trim();
  if (!clientId || !clientSecret) {
    return null;
  }
  return {
    google: {
      clientId,
      clientSecret,
      redirectURI: `${env.clientUrl}/api/auth/callback/google`,
    },
  };
}

function buildAuthInstance() {
  const client = mongoose.connection.getClient() as unknown as MongoClient;
  const db = client.db(getActiveDatabaseName()) as unknown as Db;
  const socialProviders = resolveGoogleSocialProvider();

  return betterAuth({
    database: mongodbAdapter(db, {
      client,
      transaction: false,
    }),
    secret: env.betterAuthSecret,
    baseURL: env.betterAuthUrl,
    trustedOrigins: env.corsOrigins,
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
      autoSignIn: true,
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-up/email") {
          return;
        }
        const body = (ctx.body ?? {}) as {
          name?: string;
          email?: string;
          password?: string;
        };
        if (!body.name || String(body.name).trim().length < 2) {
          throw new APIError("BAD_REQUEST", {
            message: "Name must be at least 2 characters.",
          });
        }
        const password = typeof body.password === "string" ? body.password : "";
        if (
          password.length < 6 ||
          !/[A-Z]/.test(password) ||
          !/[a-z]/.test(password)
        ) {
          throw new APIError("BAD_REQUEST", {
            message:
              "Password must be at least 6 characters and include at least one uppercase and one lowercase letter.",
          });
        }
      }),
    },
    ...(socialProviders ? { socialProviders } : {}),
    user: {
      modelName: "users",
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "buyer",
          input: false,
        },
        accountStatus: {
          type: "string",
          required: false,
          defaultValue: "active",
          input: false,
        },
        phone: {
          type: "string",
          required: false,
          defaultValue: "",
          input: true,
        },
        bio: {
          type: "string",
          required: false,
          defaultValue: "",
          input: true,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            return {
              data: {
                ...user,
                role: "buyer",
                accountStatus: "active",
              },
            };
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const dbUser = await UserModel.findById(session.userId)
              .select("accountStatus")
              .lean();
            if (dbUser && dbUser.accountStatus === "blocked") {
              throw new APIError("FORBIDDEN", {
                message: "Your account has been blocked by an administrator.",
              });
            }
          },
        },
      },
    },
    advanced: {
      defaultCookieAttributes:
        env.nodeEnv === "production"
          ? { sameSite: "none", secure: true }
          : { sameSite: "lax", secure: false },
    },
    plugins: [
      jwt({
        jwks: {
          keyPairConfig: {
            alg: "RS256",
          },
        },
        jwt: {
          issuer: env.betterAuthUrl,
          audience: env.betterAuthUrl,
          expirationTime: "7d",
          definePayload: ({ user }) => ({
            id: user.id,
            email: user.email,
            name: user.name,
            role: (user as { role?: string }).role ?? "buyer",
            accountStatus:
              (user as { accountStatus?: string }).accountStatus ?? "active",
          }),
        },
      }),
    ],
  });
}

export type PixelMartAuth = ReturnType<typeof buildAuthInstance>;

let authInstance: PixelMartAuth | null = null;

export function initAuth(): PixelMartAuth {
  if (!authInstance) {
    authInstance = buildAuthInstance();
  }
  return authInstance;
}

export function getAuth(): PixelMartAuth | null {
  if (authInstance) {
    return authInstance;
  }
  if (mongoose.connection.readyState === 1) {
    return initAuth();
  }
  return null;
}
