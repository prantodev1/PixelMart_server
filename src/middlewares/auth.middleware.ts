import crypto from "node:crypto";
import { fromNodeHeaders } from "better-auth/node";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env.js";
import { getAuth } from "../lib/auth.js";
import { AppError } from "./errorHandler.js";
import { UserModel, type AccountStatus, type UserRole } from "../models/User.model.js";

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  image?: string;
  role: UserRole;
  accountStatus: AccountStatus;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

interface BetterAuthJwtPayload extends jwt.JwtPayload {
  id?: string;
  sub?: string;
  email?: string;
  role?: string;
}

const jwkCache = new Map<string, string>();

async function getPublicKeyPemForKid(kid: string): Promise<string | null> {
  const cached = jwkCache.get(kid);
  if (cached) {
    return cached;
  }

  const auth = getAuth();
  if (!auth) {
    return null;
  }

  const jwks = await auth.api.getJwks();
  const matchingKey = jwks?.keys?.find((key) => key.kid === kid);
  if (!matchingKey) {
    return null;
  }

  const publicKeyObject = crypto.createPublicKey({
    key: matchingKey as crypto.JsonWebKey,
    format: "jwk",
  });
  const pem = publicKeyObject.export({ type: "spki", format: "pem" }).toString();
  jwkCache.set(kid, pem);
  return pem;
}

async function resolveUserIdFromRequest(req: Request): Promise<string | null> {
  const authHeader = req.headers.authorization;
  const hasCookieHeader = Boolean(req.headers.cookie);
  if (!authHeader && !hasCookieHeader) {
    return null;
  }

  const auth = getAuth();
  if (!auth) {
    throw new AppError("Authentication service unavailable (database not connected).", 503);
  }

  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new AppError("Missing authentication token.", 401);
    }

    const decodedHeader = jwt.decode(token, { complete: true });
    const kid =
      decodedHeader &&
      typeof decodedHeader === "object" &&
      decodedHeader.header &&
      typeof decodedHeader.header.kid === "string"
        ? decodedHeader.header.kid
        : "";

    if (!kid) {
      throw new AppError("Invalid token header.", 401);
    }

    let pem = await getPublicKeyPemForKid(kid);
    if (!pem) {
      jwkCache.delete(kid);
      pem = await getPublicKeyPemForKid(kid);
    }
    if (!pem) {
      throw new AppError("Unable to verify token signature key.", 401);
    }

    try {
      const verified = jwt.verify(token, pem, {
        algorithms: ["RS256"],
        issuer: env.betterAuthUrl,
        audience: env.betterAuthUrl,
      }) as BetterAuthJwtPayload;

      const userId = verified.sub || verified.id;
      if (!userId) {
        throw new AppError("Token missing user identity.", 401);
      }
      return userId;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError("Authentication token has expired.", 401);
      }
      throw new AppError("Invalid authentication token.", 401);
    }
  }

  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });

  if (!session?.user?.id) {
    return null;
  }

  return session.user.id;
}

async function loadActiveUser(userId: string): Promise<AuthenticatedUser> {
  const userDoc = await UserModel.findById(userId)
    .select("name email image role accountStatus")
    .lean();

  if (!userDoc) {
    throw new AppError("Authenticated user account was not found.", 401);
  }

  if (userDoc.accountStatus === "blocked") {
    throw new AppError(
      "Your account has been blocked by an administrator. Access denied.",
      403
    );
  }

  return {
    id: String(userDoc._id),
    email: userDoc.email,
    name: userDoc.name,
    image: userDoc.image || "",
    role: userDoc.role,
    accountStatus: userDoc.accountStatus,
  };
}

export async function verifyToken(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const userId = await resolveUserIdFromRequest(req);
    if (!userId) {
      throw new AppError("Unauthorized: authentication required.", 401);
    }

    req.user = await loadActiveUser(userId);
    next();
  } catch (error) {
    next(error);
  }
}

export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = getAuth();
    if (!auth) {
      return next();
    }
    const userId = await resolveUserIdFromRequest(req);
    if (userId) {
      req.user = await loadActiveUser(userId);
    }
    next();
  } catch {
    next();
  }
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError("Unauthorized: authentication required.", 401));
    }
    if (req.user.accountStatus === "blocked") {
      return next(new AppError("Account is blocked.", 403));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new AppError(
          `Forbidden: requires ${allowedRoles.join(" or ")} role.`,
          403
        )
      );
    }
    next();
  };
}

export const verifyAdmin = requireRole("admin");
export const verifySeller = requireRole("seller");
export const verifyBuyer = requireRole("buyer");
export const verifySellerOrAdmin = requireRole("seller", "admin");

const signUpSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters."),
  email: z.string().trim().email("Please enter a valid email address."),
  password: z
    .string()
    .min(6, "Password must be at least 6 characters.")
    .regex(/[A-Z]/, "Password must contain at least one uppercase letter.")
    .regex(/[a-z]/, "Password must contain at least one lowercase letter."),
  image: z.string().trim().optional(),
});

export function validateSignUpPayload(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const parsed = signUpSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? "Invalid registration input.";
    res.status(400).json({
      success: false,
      message: firstIssue,
      errors: parsed.error.issues,
    });
    return;
  }
  next();
}
