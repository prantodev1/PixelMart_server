import assert from "node:assert/strict";
import test from "node:test";
import {
  fulfillPaidOrder,
  type FulfillmentStore,
  type OrderRecordForFulfillment,
  type StripeSessionLike,
} from "../src/lib/orderFulfillment.js";

function createInMemoryStore(options?: { failAfterFirstItemOnce?: boolean }) {
  let order: OrderRecordForFulfillment = {
    _id: "order-1",
    buyerEmail: "buyer@pixelmart.test",
    totalAmount: 45.0,
    paymentStatus: "pending",
    orderStatus: "pending",
    fulfillmentStatus: "none",
    fulfillmentLockUntil: null,
    stripeSessionId: "cs_test_123",
    items: [
      { productId: "prod-1", quantity: 1, salesRecorded: false },
      { productId: "prod-2", quantity: 2, salesRecorded: false },
    ],
  };

  const productSales: Record<string, number> = {
    "prod-1": 0,
    "prod-2": 0,
  };

  let paymentUpdates = 0;
  let shouldFailOnce = Boolean(options?.failAfterFirstItemOnce);
  let incrementedCountInRun = 0;

  // Serialize synchronous atomic operations in JS event loop just like MongoDB single-doc updates
  const store: FulfillmentStore = {
    async findOrderById(orderId) {
      if (orderId !== String(order._id)) return null;
      return structuredClone(order);
    },
    async acquireLease(orderId, now, lockUntil) {
      if (orderId !== String(order._id)) return null;
      const isCompleted = order.fulfillmentStatus === "completed";
      const isActivelyLocked =
        order.fulfillmentStatus === "processing" &&
        order.fulfillmentLockUntil &&
        order.fulfillmentLockUntil > now;

      if (isCompleted || isActivelyLocked) {
        return null;
      }

      order.fulfillmentStatus = "processing";
      order.fulfillmentLockUntil = lockUntil;
      return structuredClone(order);
    },
    async releaseLease(orderId) {
      if (orderId === String(order._id) && order.fulfillmentStatus === "processing") {
        order.fulfillmentStatus = "none";
        order.fulfillmentLockUntil = null;
      }
    },
    async markPaymentPaid() {
      paymentUpdates += 1;
    },
    async incrementProductSales(productId, quantity) {
      if (shouldFailOnce && incrementedCountInRun >= 1) {
        shouldFailOnce = false;
        throw new Error("Simulated process crash mid-fulfillment");
      }
      productSales[productId] = (productSales[productId] ?? 0) + quantity;
      incrementedCountInRun += 1;
    },
    async markOrderItemSalesRecorded(orderId, productId) {
      if (orderId !== String(order._id)) return;
      const item = order.items.find((i) => String(i.productId) === productId);
      if (item) item.salesRecorded = true;
    },
    async finalizeOrderPaid(orderId, stripeSessionId) {
      if (orderId !== String(order._id)) return null;
      order.paymentStatus = "paid";
      order.orderStatus = "completed";
      order.fulfillmentStatus = "completed";
      order.fulfillmentLockUntil = null;
      order.stripeSessionId = stripeSessionId;
      return structuredClone(order);
    },
  };

  return {
    store,
    getOrder: () => order,
    getSales: () => productSales,
    getPaymentUpdates: () => paymentUpdates,
  };
}

const validStripeSession: StripeSessionLike = {
  id: "cs_test_123",
  payment_status: "paid",
  status: "complete",
  currency: "usd",
  amount_total: 4500,
  metadata: { orderId: "order-1" },
  payment_intent: "pi_test_123",
  customer_details: { email: "buyer@pixelmart.test" },
};

test("concurrent webhook and verify-payment fulfill the order exactly once", async () => {
  const { store, getOrder, getSales, getPaymentUpdates } = createInMemoryStore();

  const [res1, res2] = await Promise.all([
    fulfillPaidOrder({
      orderId: "order-1",
      stripeSession: validStripeSession,
      verifiedSource: "webhook",
      store,
    }),
    fulfillPaidOrder({
      orderId: "order-1",
      stripeSession: validStripeSession,
      verifiedSource: "verify-session",
      store,
    }),
  ]);

  assert.equal(res1?.paymentStatus, "paid");
  assert.equal(res2?.paymentStatus, "paid");
  assert.equal(getOrder().fulfillmentStatus, "completed");
  assert.equal(getSales()["prod-1"], 1);
  assert.equal(getSales()["prod-2"], 2);
  assert.equal(getPaymentUpdates(), 1);
});

test("duplicate Stripe webhook events remain idempotent", async () => {
  const { store, getSales, getPaymentUpdates } = createInMemoryStore();

  await fulfillPaidOrder({
    orderId: "order-1",
    stripeSession: validStripeSession,
    verifiedSource: "webhook",
    store,
  });

  await fulfillPaidOrder({
    orderId: "order-1",
    stripeSession: validStripeSession,
    verifiedSource: "webhook",
    store,
  });

  assert.equal(getSales()["prod-1"], 1);
  assert.equal(getSales()["prod-2"], 2);
  assert.equal(getPaymentUpdates(), 1);
});

test("recovers safely from mid-fulfillment crash without double-incrementing sales", async () => {
  const { store, getOrder, getSales } = createInMemoryStore({
    failAfterFirstItemOnce: true,
  });

  await assert.rejects(
    fulfillPaidOrder({
      orderId: "order-1",
      stripeSession: validStripeSession,
      verifiedSource: "webhook",
      store,
    }),
    /Simulated process crash/
  );

  // Order must remain unpaid while incomplete, with item 1 already recorded
  assert.equal(getOrder().paymentStatus, "pending");
  assert.equal(getSales()["prod-1"], 1);
  assert.equal(getSales()["prod-2"], 0);

  // Retry succeeds and increments ONLY the remaining item
  const recovered = await fulfillPaidOrder({
    orderId: "order-1",
    stripeSession: validStripeSession,
    verifiedSource: "verify-session",
    store,
  });

  assert.equal(recovered?.paymentStatus, "paid");
  assert.equal(getSales()["prod-1"], 1);
  assert.equal(getSales()["prod-2"], 2);
});

test("rejects amount mismatch, currency mismatch, metadata mismatch, and unpaid sessions", async () => {
  const { store, getOrder, getSales } = createInMemoryStore();

  await assert.rejects(
    fulfillPaidOrder({
      orderId: "order-1",
      stripeSession: { ...validStripeSession, amount_total: 100 },
      verifiedSource: "verify-session",
      store,
    }),
    /amount does not match/
  );

  await assert.rejects(
    fulfillPaidOrder({
      orderId: "order-1",
      stripeSession: { ...validStripeSession, currency: "eur" },
      verifiedSource: "verify-session",
      store,
    }),
    /Unexpected payment currency/
  );

  await assert.rejects(
    fulfillPaidOrder({
      orderId: "order-1",
      stripeSession: { ...validStripeSession, metadata: { orderId: "other-order" } },
      verifiedSource: "verify-session",
      store,
    }),
    /metadata does not match/
  );

  await assert.rejects(
    fulfillPaidOrder({
      orderId: "order-1",
      stripeSession: { ...validStripeSession, id: "cs_wrong_session" },
      verifiedSource: "verify-session",
      store,
    }),
    /session ID does not match/
  );

  await assert.rejects(
    fulfillPaidOrder({
      orderId: "order-1",
      stripeSession: { ...validStripeSession, payment_status: "unpaid" },
      verifiedSource: "verify-session",
      store,
    }),
    /not been marked as paid/
  );

  assert.equal(getOrder().paymentStatus, "pending");
  assert.equal(getSales()["prod-1"], 0);
  assert.equal(getSales()["prod-2"], 0);
});
