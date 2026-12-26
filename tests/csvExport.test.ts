import assert from "node:assert/strict";
import http from "node:http";
import test, { mock } from "node:test";
import express from "express";
import { createApp } from "../src/app.js";
import { buildOrdersCsv, sanitizeCsvCell, toCsv } from "../src/lib/csv.js";
import { verifyAdmin, type AuthenticatedUser } from "../src/middlewares/auth.middleware.js";
import { errorHandler } from "../src/middlewares/errorHandler.js";
import { AuditLogModel } from "../src/models/AuditLog.model.js";
import { OrderModel } from "../src/models/Order.model.js";
import { handleExportAdminOrders } from "../src/routes/admin.route.js";

test("sanitizeCsvCell neutralizes formula injection, quotes special characters, and keeps numbers", () => {
  assert.equal(sanitizeCsvCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
  assert.equal(sanitizeCsvCell("+1+1"), "'+1+1");
  assert.equal(sanitizeCsvCell("-cmd|' /C calc'!A0"), "'-cmd|' /C calc'!A0");
  assert.equal(sanitizeCsvCell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(
    sanitizeCsvCell("  =HYPERLINK(\"http://evil.test\")"),
    "\"'  =HYPERLINK(\"\"http://evil.test\"\")\""
  );
  assert.equal(sanitizeCsvCell("\t=1+1"), "'\t=1+1");
  assert.equal(sanitizeCsvCell("Hello, \"world\"\nnext"), "\"Hello, \"\"world\"\"\nnext\"");
  assert.equal(sanitizeCsvCell(-5.25), "-5.25");
  assert.equal(sanitizeCsvCell(null), "");
  assert.equal(sanitizeCsvCell(true), "true");
});

test("toCsv emits BOM, CRLF records, and header row; buildOrdersCsv maps order fields safely", () => {
  const csv = toCsv(["Name", "Value"], [["A, B", 12], ["=1+1", "x"]]);
  assert.ok(csv.startsWith("\uFEFFName,Value\r\n"));
  assert.ok(csv.includes('"A, B",12\r\n'));
  assert.ok(csv.includes("'=1+1,x\r\n"));

  const ordersCsv = buildOrdersCsv([
    {
      orderNumber: "PM-100",
      createdAt: new Date("2026-03-01T12:00:00.000Z"),
      buyerName: "=HYPERLINK(\"http://evil.test\")",
      buyerEmail: "buyer@example.com",
      paymentStatus: "paid",
      orderStatus: "completed",
      itemCount: 2,
      items: "UI Kit; Icons, Pack",
      subtotal: 100,
      discountAmount: 10,
      totalAmount: 90,
      currency: "usd",
    },
  ]);
  assert.ok(
    ordersCsv.includes(
      '"\'=HYPERLINK(""http://evil.test"")",buyer@example.com,paid,completed,2,"UI Kit; Icons, Pack",100,10,90,USD'
    )
  );
  assert.ok(ordersCsv.includes("2026-03-01T12:00:00.000Z"));
});

test("order export endpoint rejects unauthenticated requests with 401", async () => {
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
    const res = await fetch(`http://127.0.0.1:${address.port}/api/admin/orders/export`);
    assert.equal(res.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("admin orders export returns a safe CSV attachment and records an audit entry", async (t) => {
  let capturedFilter: Record<string, unknown> = {};
  let capturedLimit = 0;
  const sampleOrders = [
    {
      orderNumber: "PM-200",
      createdAt: new Date("2026-04-02T09:30:00.000Z"),
      buyerName: "@malicious",
      buyerEmail: "buyer@example.com",
      paymentStatus: "paid",
      orderStatus: "completed",
      items: [
        { title: "Design Kit", quantity: 1 },
        { title: "Icon Pack", quantity: 2 },
      ],
      subtotal: 80,
      discountAmount: 5,
      totalAmount: 75,
      currency: "usd",
    },
  ];

  const findMock = mock.method(
    OrderModel,
    "find",
    (filter: Record<string, unknown>) => {
      capturedFilter = filter;
      return {
        select() {
          return this;
        },
        sort() {
          return this;
        },
        limit(value: number) {
          capturedLimit = value;
          return this;
        },
        lean: async () => sampleOrders,
      };
    }
  );
  let auditDoc: Record<string, unknown> | null = null;
  const auditCreateMock = mock.method(
    AuditLogModel,
    "create",
    async (doc: Record<string, unknown>) => {
      auditDoc = doc;
      return doc;
    }
  );
  t.after(() => {
    findMock.mock.restore();
    auditCreateMock.mock.restore();
  });

  let activeUser: AuthenticatedUser | undefined;
  const testApp = express();
  testApp.get(
    "/api/admin/orders/export",
    (req, _res, next) => {
      req.user = activeUser;
      next();
    },
    verifyAdmin,
    handleExportAdminOrders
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
    const denied = await fetch(
      `http://127.0.0.1:${address.port}/api/admin/orders/export?status=paid`
    );
    assert.equal(denied.status, 403);

    activeUser = { ...activeUser, email: "admin@example.com", role: "admin" };
    const res = await fetch(
      `http://127.0.0.1:${address.port}/api/admin/orders/export?status=paid&search=buyer`
    );
    assert.equal(res.status, 200);
    assert.equal(capturedFilter.paymentStatus, "paid");
    assert.ok(Array.isArray(capturedFilter.$or));
    assert.equal(capturedLimit, 5001);
    assert.match(res.headers.get("content-type") || "", /text\/csv/);
    assert.match(
      res.headers.get("content-disposition") || "",
      /^attachment; filename="pixelmart-orders-\d{4}-\d{2}-\d{2}\.csv"$/
    );
    assert.equal(res.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");

    const bytes = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const text = bytes.toString("utf8");
    assert.ok(text.includes("'@malicious"));
    assert.ok(text.includes("PM-200"));
    assert.ok(text.includes("3,Design Kit; Icon Pack,80,5,75,USD"));

    assert.ok(auditDoc);
    const savedAudit = auditDoc as unknown as Record<string, unknown>;
    assert.equal(savedAudit.action, "orders.exported");
    assert.equal(savedAudit.targetType, "order");
    assert.deepEqual(savedAudit.metadata, { rowCount: 1, status: "paid", search: "buyer" });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
