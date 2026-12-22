import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import type { NextFunction, Request, Response } from "express";
import { createApp } from "../src/app.js";
import {
  BUSINESS_TIMEZONE,
  formatCurrencyAmount,
  getAsiaDhakaDateRanges,
} from "../src/lib/dateTimezone.js";
import {
  verifyAdmin,
  verifyBuyer,
  verifySeller,
  type AuthenticatedUser,
} from "../src/middlewares/auth.middleware.js";

function invokeMiddleware(
  middleware: (req: Request, res: Response, next: NextFunction) => void,
  user?: AuthenticatedUser
): Promise<Error | null> {
  return new Promise((resolve) => {
    const req = { user } as Request;
    const res = {} as Response;
    middleware(req, res, (err?: unknown) => {
      resolve(err instanceof Error ? err : err ? new Error(String(err)) : null);
    });
  });
}

test("getAsiaDhakaDateRanges computes UTC+06:00 day and month boundaries accurately", () => {
  assert.equal(BUSINESS_TIMEZONE, "Asia/Dhaka");

  // 2026-12-17T17:59:59.999Z === 2026-12-17 23:59:59.999+06:00 (still Dec 17 in Dhaka)
  const beforeDhakaMidnight = new Date("2026-12-17T17:59:59.999Z");
  const r1 = getAsiaDhakaDateRanges(beforeDhakaMidnight);
  assert.equal(r1.todayLabel, "2026-12-17");
  assert.equal(r1.thisMonthLabel, "Dec 2026");
  assert.equal(r1.lastMonthLabel, "Nov 2026");
  assert.equal(r1.todayStart.toISOString(), "2026-12-16T18:00:00.000Z");
  assert.equal(r1.todayEnd.toISOString(), "2026-12-17T17:59:59.999Z");
  assert.equal(r1.thisMonthStart.toISOString(), "2026-11-30T18:00:00.000Z");
  assert.equal(r1.thisMonthEnd.toISOString(), "2026-12-31T17:59:59.999Z");
  assert.equal(r1.lastMonthStart.toISOString(), "2026-10-31T18:00:00.000Z");
  assert.equal(r1.lastMonthEnd.toISOString(), "2026-11-30T17:59:59.999Z");

  // 2026-12-17T18:00:00.000Z === 2026-12-18 00:00:00.000+06:00 (rolled into Dec 18 in Dhaka)
  const atDhakaMidnight = new Date("2026-12-17T18:00:00.000Z");
  const r2 = getAsiaDhakaDateRanges(atDhakaMidnight);
  assert.equal(r2.todayLabel, "2026-12-18");
  assert.equal(r2.todayStart.toISOString(), "2026-12-17T18:00:00.000Z");
  assert.equal(r2.todayEnd.toISOString(), "2026-12-18T17:59:59.999Z");

  // Year boundary: 2026-12-31T18:00:00.000Z === 2027-01-01 00:00:00.000+06:00
  const newYearDhaka = new Date("2026-12-31T18:00:00.000Z");
  const r3 = getAsiaDhakaDateRanges(newYearDhaka);
  assert.equal(r3.todayLabel, "2027-01-01");
  assert.equal(r3.thisMonthLabel, "Jan 2027");
  assert.equal(r3.lastMonthLabel, "Dec 2026");
});

test("formatCurrencyAmount formats currencies distinctly without mixing", () => {
  assert.equal(formatCurrencyAmount(15, "usd"), "$15.00");
  assert.equal(formatCurrencyAmount(0, "usd"), "$0.00");
  assert.ok(formatCurrencyAmount(42.5, "eur").includes("42.50"));
});

test("role middlewares enforce strict Buyer, Seller, Admin, and active-status isolation", async () => {
  const buyerUser: AuthenticatedUser = {
    id: "507f1f77bcf86cd799439011",
    email: "buyer@test.com",
    name: "Buyer",
    role: "buyer",
    accountStatus: "active",
  };
  const sellerUser: AuthenticatedUser = {
    ...buyerUser,
    role: "seller",
  };
  const adminUser: AuthenticatedUser = {
    ...buyerUser,
    role: "admin",
  };
  const blockedUser: AuthenticatedUser = {
    ...sellerUser,
    accountStatus: "blocked",
  };

  const unauthErr = await invokeMiddleware(verifyAdmin, undefined);
  assert.match(unauthErr?.message ?? "", /Unauthorized/);

  const blockedErr = await invokeMiddleware(verifySeller, blockedUser);
  assert.match(blockedErr?.message ?? "", /blocked/);

  const buyerOnAdmin = await invokeMiddleware(verifyAdmin, buyerUser);
  assert.match(buyerOnAdmin?.message ?? "", /Forbidden/);

  const sellerOnAdmin = await invokeMiddleware(verifyAdmin, sellerUser);
  assert.match(sellerOnAdmin?.message ?? "", /Forbidden/);

  const buyerOnSeller = await invokeMiddleware(verifySeller, buyerUser);
  assert.match(buyerOnSeller?.message ?? "", /Forbidden/);

  assert.equal(await invokeMiddleware(verifyBuyer, buyerUser), null);
  assert.equal(await invokeMiddleware(verifySeller, sellerUser), null);
  assert.equal(await invokeMiddleware(verifyAdmin, adminUser), null);
});

test("unauthenticated requests to AI assistant routes are strictly rejected with 401", async () => {
  const isolatedApp = createApp({
    ensureInitialized: async () => ({ connected: true, database: "pixelmart" }),
  });
  const server = http.createServer(isolatedApp);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };

  const postJson = (routePath: string, body: unknown) =>
    new Promise<number>((resolve, reject) => {
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: address.port,
          path: routePath,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on("error", reject);
      req.write(payload);
      req.end();
    });

  try {
    for (const route of [
      "/api/ai/assistant",
      "/api/ai/assistant/buyer",
      "/api/ai/assistant/seller",
      "/api/ai/assistant/admin",
    ]) {
      const status = await postJson(route, { message: "How much did I earn today?" });
      assert.equal(status, 401, `Expected strict 401 for ${route}, received ${status}`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
