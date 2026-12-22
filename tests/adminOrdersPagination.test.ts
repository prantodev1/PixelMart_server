import assert from "node:assert/strict";
import http from "node:http";
import test, { mock } from "node:test";
import express from "express";
import { createApp } from "../src/app.js";
import {
  verifyAdmin,
  type AuthenticatedUser,
} from "../src/middlewares/auth.middleware.js";
import { errorHandler } from "../src/middlewares/errorHandler.js";
import { OrderModel } from "../src/models/Order.model.js";
import {
  DEFAULT_ADMIN_ORDERS_PAGE_SIZE,
  MAX_ADMIN_ORDERS_PAGE_SIZE,
  buildPaginationMeta,
  handleGetAdminOrders,
  parseAdminOrdersPagination,
} from "../src/routes/admin.route.js";

test("parseAdminOrdersPagination defaults, clamps max limit, and rejects invalid inputs", () => {
  assert.deepEqual(parseAdminOrdersPagination({}), {
    page: 1,
    limit: DEFAULT_ADMIN_ORDERS_PAGE_SIZE,
    skip: 0,
  });

  assert.deepEqual(parseAdminOrdersPagination({ page: "3", limit: "5" }), {
    page: 3,
    limit: 5,
    skip: 10,
  });

  assert.deepEqual(parseAdminOrdersPagination({ page: "2", limit: "500" }), {
    page: 2,
    limit: MAX_ADMIN_ORDERS_PAGE_SIZE,
    skip: MAX_ADMIN_ORDERS_PAGE_SIZE,
  });

  for (const invalid of ["0", "-1", "1.5", "abc"]) {
    assert.throws(
      () => parseAdminOrdersPagination({ page: invalid }),
      /page must be a positive integer/
    );
    assert.throws(
      () => parseAdminOrdersPagination({ limit: invalid }),
      /limit must be a positive integer/
    );
  }
});

test("buildPaginationMeta computes boundaries across empty, multi-page, and trailing pages", () => {
  assert.deepEqual(buildPaginationMeta(0, 1, 10), {
    totalCount: 0,
    currentPage: 1,
    totalPages: 1,
    pageSize: 10,
    hasNextPage: false,
    hasPrevPage: false,
  });

  assert.deepEqual(buildPaginationMeta(12, 1, 5), {
    totalCount: 12,
    currentPage: 1,
    totalPages: 3,
    pageSize: 5,
    hasNextPage: true,
    hasPrevPage: false,
  });

  assert.deepEqual(buildPaginationMeta(12, 2, 5), {
    totalCount: 12,
    currentPage: 2,
    totalPages: 3,
    pageSize: 5,
    hasNextPage: true,
    hasPrevPage: true,
  });

  assert.deepEqual(buildPaginationMeta(12, 3, 5), {
    totalCount: 12,
    currentPage: 3,
    totalPages: 3,
    pageSize: 5,
    hasNextPage: false,
    hasPrevPage: true,
  });
});

test("GET /api/admin/orders rejects unauthenticated requests with 401", async () => {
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
    const res = await fetch(
      `http://127.0.0.1:${address.port}/api/admin/orders?page=1&limit=5`
    );
    assert.equal(res.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("admin orders route enforces verifyAdmin RBAC and executes skip/limit pagination cleanly", async (t) => {
  const sampleOrders = Array.from({ length: 12 }).map((_, idx) => ({
    _id: `order-${idx + 1}`,
    orderNumber: `PM-TEST-${String(idx + 1).padStart(2, "0")}`,
    buyerName: `Buyer ${idx + 1}`,
    buyerEmail: `buyer${idx + 1}@example.com`,
    totalAmount: 25,
    paymentStatus: "paid",
    orderStatus: "completed",
    items: [],
    createdAt: new Date().toISOString(),
  }));

  let recordedSkip = -1;
  let recordedLimit = -1;

  const findMock = mock.method(
    OrderModel,
    "find",
    (filter: Record<string, unknown>) => {
      const matches = sampleOrders.filter((order) => {
        if (filter.paymentStatus && order.paymentStatus !== filter.paymentStatus) {
          return false;
        }
        return true;
      });
      return {
        populate() {
          return this;
        },
        sort() {
          return this;
        },
        skip(val: number) {
          recordedSkip = val;
          return this;
        },
        limit(val: number) {
          recordedLimit = val;
          return this;
        },
        lean: async () => matches.slice(recordedSkip, recordedSkip + recordedLimit),
      };
    }
  );

  const countMock = mock.method(
    OrderModel,
    "countDocuments",
    async () => sampleOrders.length
  );

  t.after(() => {
    findMock.mock.restore();
    countMock.mock.restore();
  });

  let activeUser: AuthenticatedUser | undefined;
  const testApp = express();
  testApp.get(
    "/api/admin/orders",
    (req, _res, next) => {
      req.user = activeUser;
      next();
    },
    verifyAdmin,
    handleGetAdminOrders
  );
  testApp.use(errorHandler);

  const server = http.createServer(testApp);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };

  try {
    activeUser = {
      id: "507f1f77bcf86cd799439011",
      email: "buyer@test.com",
      name: "Buyer",
      role: "buyer",
      accountStatus: "active",
    };
    const buyerRes = await fetch(
      `http://127.0.0.1:${address.port}/api/admin/orders?page=1&limit=5`
    );
    assert.equal(buyerRes.status, 403);

    activeUser = {
      ...activeUser,
      role: "seller",
      email: "seller@test.com",
    };
    const sellerRes = await fetch(
      `http://127.0.0.1:${address.port}/api/admin/orders?page=1&limit=5`
    );
    assert.equal(sellerRes.status, 403);

    activeUser = {
      ...activeUser,
      role: "admin",
      email: "admin@test.com",
    };

    const page2Res = await fetch(
      `http://127.0.0.1:${address.port}/api/admin/orders?page=2&limit=5&status=paid`
    );
    assert.equal(page2Res.status, 200);
    const page2Body = (await page2Res.json()) as {
      success: boolean;
      data: Array<{ orderNumber: string }>;
      pagination: {
        totalCount: number;
        currentPage: number;
        totalPages: number;
        pageSize: number;
        hasNextPage: boolean;
        hasPrevPage: boolean;
      };
    };

    assert.equal(page2Body.success, true);
    assert.equal(recordedSkip, 5);
    assert.equal(recordedLimit, 5);
    assert.equal(page2Body.data.length, 5);
    assert.equal(page2Body.data[0]?.orderNumber, "PM-TEST-06");
    assert.deepEqual(page2Body.pagination, {
      totalCount: 12,
      currentPage: 2,
      totalPages: 3,
      pageSize: 5,
      hasNextPage: true,
      hasPrevPage: true,
    });

    const invalidRes = await fetch(
      `http://127.0.0.1:${address.port}/api/admin/orders?page=-1&limit=5`
    );
    assert.equal(invalidRes.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
