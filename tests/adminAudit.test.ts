import assert from "node:assert/strict";
import http from "node:http";
import test, { mock } from "node:test";
import express from "express";
import { createApp } from "../src/app.js";
import { recordAdminAudit } from "../src/lib/auditLog.js";
import { verifyAdmin, type AuthenticatedUser } from "../src/middlewares/auth.middleware.js";
import { errorHandler } from "../src/middlewares/errorHandler.js";
import { AuditLogModel } from "../src/models/AuditLog.model.js";
import {
  DEFAULT_ADMIN_AUDIT_PAGE_SIZE,
  MAX_ADMIN_AUDIT_PAGE_SIZE,
  handleGetAdminAuditLogs,
  parseAdminAuditPagination,
} from "../src/routes/admin.route.js";

test("parseAdminAuditPagination applies defaults, clamps limits, and rejects invalid values", () => {
  assert.deepEqual(parseAdminAuditPagination({}), {
    page: 1,
    limit: DEFAULT_ADMIN_AUDIT_PAGE_SIZE,
    skip: 0,
  });
  assert.deepEqual(parseAdminAuditPagination({ page: "3", limit: "10" }), {
    page: 3,
    limit: 10,
    skip: 20,
  });
  assert.deepEqual(parseAdminAuditPagination({ page: "1", limit: "9999" }), {
    page: 1,
    limit: MAX_ADMIN_AUDIT_PAGE_SIZE,
    skip: 0,
  });
  assert.throws(() => parseAdminAuditPagination({ page: "0" }), /page must be a positive integer/);
  assert.throws(
    () => parseAdminAuditPagination({ limit: "-5" }),
    /limit must be a positive integer/
  );
});

test("recordAdminAudit trims and normalizes fields and reports persistence success", async (t) => {
  let createdDoc: Record<string, unknown> | null = null;
  const createMock = mock.method(AuditLogModel, "create", async (doc: Record<string, unknown>) => {
    createdDoc = doc;
    return doc;
  });
  t.after(() => createMock.mock.restore());

  const ok = await recordAdminAudit({
    actorId: "507f1f77bcf86cd799439011",
    actorEmail: "  ADMIN@Example.com ",
    actorName: "  Admin User  ",
    action: "  user.status_changed  ",
    targetType: "user",
    targetId: " 507f1f77bcf86cd799439012 ",
    targetLabel: "  buyer@example.com ",
    summary: `  ${"x".repeat(700)}  `,
    metadata: { previousStatus: "active", newStatus: "blocked" },
    ipAddress: " 127.0.0.1 ",
    userAgent: `  ${"a".repeat(400)}  `,
  });

  assert.equal(ok, true);
  assert.ok(createdDoc);
  const saved = createdDoc as unknown as Record<string, unknown>;
  assert.equal(saved.actorEmail, "admin@example.com");
  assert.equal(saved.actorName, "Admin User");
  assert.equal(saved.action, "user.status_changed");
  assert.equal(saved.targetId, "507f1f77bcf86cd799439012");
  assert.equal(saved.targetLabel, "buyer@example.com");
  assert.equal(String(saved.summary).length, 500);
  assert.equal(String(saved.userAgent).length, 255);
  assert.equal(saved.ipAddress, "127.0.0.1");
  assert.deepEqual(saved.metadata, { previousStatus: "active", newStatus: "blocked" });
});

test("recordAdminAudit never throws when persistence fails", async (t) => {
  const errorMock = mock.method(console, "error", () => {});
  const createMock = mock.method(AuditLogModel, "create", async () => {
    throw new Error("audit storage offline");
  });
  t.after(() => {
    errorMock.mock.restore();
    createMock.mock.restore();
  });

  const ok = await recordAdminAudit({
    actorId: "507f1f77bcf86cd799439011",
    actorEmail: "admin@example.com",
    actorName: "Admin",
    action: "product.deleted",
    targetType: "product",
    targetId: "507f1f77bcf86cd799439013",
    targetLabel: "Demo Kit",
    summary: "Deleted product.",
  });

  assert.equal(ok, false);
  assert.equal(errorMock.mock.callCount(), 1);
});

test("GET /api/admin/audit-logs rejects unauthenticated requests with 401", async () => {
  const app = createApp({
    ensureInitialized: async () => ({
      connected: true,
      database: "pixelmart",
      reuseExistingConnection: true,
    }),
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };
  try {
    const res = await fetch(`http://127.0.0.1:${address.port}/api/admin/audit-logs`);
    assert.equal(res.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("admin audit route enforces admin role and applies filters with pagination", async (t) => {
  const sampleLogs = Array.from({ length: 8 }).map((_, index) => ({
    _id: `audit-${index + 1}`,
    action: index % 2 === 0 ? "user.status_changed" : "product.deleted",
    targetType: index % 2 === 0 ? "user" : "product",
    actorEmail: "admin@example.com",
    actorName: "Admin",
    targetLabel: index % 2 === 0 ? `user${index}@example.com` : `Product ${index}`,
    summary: `Action ${index + 1}`,
    createdAt: new Date(2026, 0, index + 1).toISOString(),
  }));

  let capturedFilter: Record<string, unknown> = {};
  let recordedSkip = -1;
  let recordedLimit = -1;

  const findMock = mock.method(
    AuditLogModel,
    "find",
    (filter: Record<string, unknown>) => {
      capturedFilter = filter;
      const matches = sampleLogs.filter((entry) => {
        if (filter.action && entry.action !== filter.action) return false;
        if (filter.targetType && entry.targetType !== filter.targetType) return false;
        return true;
      });
      return {
        sort() {
          return this;
        },
        skip(value: number) {
          recordedSkip = value;
          return this;
        },
        limit(value: number) {
          recordedLimit = value;
          return this;
        },
        lean: async () => matches.slice(recordedSkip, recordedSkip + recordedLimit),
      };
    }
  );
  const countMock = mock.method(
    AuditLogModel,
    "countDocuments",
    async () => sampleLogs.filter((entry) => entry.action === "user.status_changed").length
  );
  t.after(() => {
    findMock.mock.restore();
    countMock.mock.restore();
  });

  let activeUser: AuthenticatedUser | undefined;
  const testApp = express();
  testApp.get(
    "/api/admin/audit-logs",
    (req, _res, next) => {
      req.user = activeUser;
      next();
    },
    verifyAdmin,
    handleGetAdminAuditLogs
  );
  testApp.use(errorHandler);

  const server = http.createServer(testApp);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };

  try {
    activeUser = {
      id: "507f1f77bcf86cd799439011",
      email: "buyer@example.com",
      name: "Buyer",
      role: "buyer",
      accountStatus: "active",
    };
    const denied = await fetch(`http://127.0.0.1:${address.port}/api/admin/audit-logs`);
    assert.equal(denied.status, 403);

    activeUser = { ...activeUser, email: "admin@example.com", role: "admin" };
    const res = await fetch(
      `http://127.0.0.1:${address.port}/api/admin/audit-logs?action=user.status_changed&targetType=user&search=user&page=2&limit=2`
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      success: boolean;
      data: Array<{ _id: string }>;
      pagination: {
        totalCount: number;
        currentPage: number;
        totalPages: number;
        pageSize: number;
        hasNextPage: boolean;
        hasPrevPage: boolean;
      };
    };
    assert.equal(body.success, true);
    assert.equal(capturedFilter.action, "user.status_changed");
    assert.equal(capturedFilter.targetType, "user");
    assert.equal(recordedSkip, 2);
    assert.equal(recordedLimit, 2);
    assert.ok(Array.isArray(capturedFilter.$or));
    assert.deepEqual(
      (body.data as Array<{ _id: string }>).map((entry) => entry._id),
      ["audit-5", "audit-7"]
    );
    assert.deepEqual(body.pagination, {
      totalCount: 4,
      currentPage: 2,
      totalPages: 2,
      pageSize: 2,
      hasNextPage: false,
      hasPrevPage: true,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
