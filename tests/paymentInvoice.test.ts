import assert from "node:assert/strict";
import test from "node:test";
import { Types } from "mongoose";
import {
  createMongooseStore,
  fulfillPaidOrder,
  type FulfillmentStore,
  type OrderRecordForFulfillment,
  type StripeSessionLike,
} from "../src/lib/orderFulfillment.js";
import {
  generatePaymentInvoicePdf,
  type PaymentInvoiceData,
} from "../src/lib/paymentPdf.js";
import { OrderModel } from "../src/models/Order.model.js";
import { PaymentModel } from "../src/models/Payment.model.js";
import { UserModel } from "../src/models/User.model.js";
import {
  getPaymentInvoiceForOrder,
  renderPaymentInvoicePdf,
} from "../src/services/paymentInvoice.service.js";

function extractPdfText(buffer: Buffer): string {
  const content = buffer.toString("latin1");
  const matches = [...content.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)];
  return matches
    .map((match) => match[1].replace(/\\([()\\])/g, "$1"))
    .join("\n");
}

function createInvoiceData(overrides: Partial<PaymentInvoiceData> = {}): PaymentInvoiceData {
  return {
    invoiceNumber: "INV-PM-TEST-100",
    invoiceGeneratedAt: new Date("2026-12-24T09:00:00.000Z"),
    orderNumber: "PM-TEST-100",
    orderDate: new Date("2026-12-23T10:00:00.000Z"),
    currency: "usd",
    customer: {
      name: "Test Buyer",
      email: "buyer@example.com",
      phone: "+8801700000000",
      billingAddress: "House 1, Road 2, Dhaka, Bangladesh",
    },
    items: [
      {
        title: "Pro Dashboard UI Kit",
        quantity: 1,
        unitPrice: 50,
        subtotal: 50,
      },
    ],
    subtotal: 50,
    discount: 5,
    tax: 0,
    shipping: 0,
    total: 45,
    payment: {
      method: "Card",
      provider: "Stripe",
      status: "paid",
      paymentDate: new Date("2026-12-23T10:05:00.000Z"),
      paymentTime: "10:05:00 UTC",
      transactionId: "TXN-TEST-ABC123",
      paymentIntentId: "pi_test_123456789",
      gatewayReferenceId: "ch_test_987654321",
      cardBrand: "visa",
      cardLast4: "4242",
      paidAmount: 45,
    },
    verification: {
      transaction: "TXN-TEST-ABC123",
      order: "PM-TEST-100",
      gatewayStatus: "Paid",
      verificationSource: "Stripe Webhook (signed event)",
      validatedAt: new Date("2026-12-23T10:05:05.000Z"),
    },
    refund: { status: "none" },
    business: {
      name: "PixelMart",
      address: "PixelMart Digital Marketplace, Online Store",
      supportEmail: "support@pixelmart.com",
    },
    ...overrides,
  };
}

test("paid invoice PDF renders complete real payment information and masks card data", async () => {
  const orderId = new Types.ObjectId();
  const paymentId = new Types.ObjectId();
  const buyerId = new Types.ObjectId();
  const productId = new Types.ObjectId();
  const createdAt = new Date("2026-12-23T10:00:00.000Z");
  const paidAt = new Date("2026-12-23T10:05:00.000Z");

  const orderDocument = {
    _id: orderId,
    orderNumber: "PM-TEST-100",
    buyerId,
    buyerName: "Test Buyer",
    buyerEmail: "buyer@example.com",
    items: [
      {
        productId,
        title: "Pro Dashboard UI Kit",
        quantity: 1,
        regularPrice: 50,
        unitPrice: 45,
        sellerId: new Types.ObjectId(),
        sellerName: "Seller",
        fileType: "PDF",
        fileSizeLabel: "2 MB",
      },
    ],
    subtotal: 50,
    discountAmount: 5,
    taxAmount: 0,
    shippingAmount: 0,
    totalAmount: 45,
    currency: "usd",
    paymentStatus: "paid",
    orderStatus: "completed",
    fulfillmentStatus: "completed",
    stripeSessionId: "cs_test_verified_100",
    paymentId,
    createdAt,
    updatedAt: paidAt,
  };

  const paymentDocument = {
    _id: paymentId,
    transactionId: "TXN-TEST-ABC123",
    orderId,
    orderNumber: "PM-TEST-100",
    buyerId,
    buyerEmail: "buyer@example.com",
    gateway: "stripe",
    amount: 45,
    currency: "usd",
    status: "paid",
    stripeSessionId: "cs_test_verified_100",
    stripePaymentIntentId: "pi_test_123456789",
    gatewayReferenceId: "ch_test_987654321",
    paymentMethod: "card",
    cardBrand: "visa",
    cardLast4: "4242",
    paidAt,
    validatedAt: new Date("2026-12-23T10:05:05.000Z"),
    validationDetails: {
      paymentStatus: "paid",
      customerEmail: "buyer@example.com",
      amountTotal: 45,
      verifiedSource: "webhook",
    },
    createdAt,
    updatedAt: paidAt,
  };

  const buyerDocument = {
    _id: buyerId,
    name: "Test Buyer",
    email: "buyer@example.com",
    phone: "+8801700000000",
    billingAddress: "House 1, Road 2, Dhaka, Bangladesh",
  };

  const orderModel = OrderModel as unknown as { findById: unknown };
  const paymentModel = PaymentModel as unknown as { findById: unknown; findOne: unknown };
  const userModel = UserModel as unknown as { findById: unknown };
  const originalOrderFindById = orderModel.findById;
  const originalPaymentFindById = paymentModel.findById;
  const originalPaymentFindOne = paymentModel.findOne;
  const originalUserFindById = userModel.findById;

  try {
    orderModel.findById = () => ({ lean: async () => orderDocument });
    paymentModel.findById = () => ({ lean: async () => paymentDocument });
    paymentModel.findOne = () => ({ sort: () => ({ lean: async () => paymentDocument }) });
    userModel.findById = () => ({ select: () => ({ lean: async () => buyerDocument }) });

    const result = await getPaymentInvoiceForOrder(String(orderId));
    assert.ok(result, "invoice result should be returned");

    assert.equal(result.data.payment.status, "paid");
    assert.equal(result.data.payment.provider, "Stripe");
    assert.equal(result.data.payment.method, "Card");
    assert.equal(result.data.payment.cardBrand, "visa");
    assert.equal(result.data.payment.cardLast4, "4242");
    assert.equal(result.data.payment.transactionId, "TXN-TEST-ABC123");
    assert.equal(result.data.payment.paymentIntentId, "pi_test_123456789");
    assert.equal(result.data.payment.gatewayReferenceId, "ch_test_987654321");
    assert.equal(result.data.payment.paymentTime, "10:05:00 UTC");
    assert.equal(result.data.payment.paidAmount, 45);

    const pdfBuffer = renderPaymentInvoicePdf(result.data);
    assert.ok(pdfBuffer.subarray(0, 8).toString("ascii") === "%PDF-1.4");
    const text = extractPdfText(pdfBuffer);

    for (const expected of [
      "PAYMENT INFORMATION",
      "Card",
      "Stripe",
      "PAID",
      "Dec 23, 2026",
      "10:05:00 UTC",
      "TXN-TEST-ABC123",
      "pi_test_123456789",
      "ch_test_987654321",
      "Visa",
      "**** 4242",
      "USD",
      "$45.00 USD",
      "REFUND STATUS",
      "Not applicable",
    ]) {
      assert.ok(text.includes(expected), `PDF text should include ${expected}`);
    }

    assert.equal(text.includes("4242424242424242"), false, "full card number must never appear");
    assert.equal(/sk_(test|live)_/.test(text), false, "Stripe secret keys must never appear");
    assert.equal(/whsec_/.test(text), false, "webhook secrets must never appear");
  } finally {
    orderModel.findById = originalOrderFindById;
    paymentModel.findById = originalPaymentFindById;
    paymentModel.findOne = originalPaymentFindOne;
    userModel.findById = originalUserFindById;
  }
});

test("invoice service falls back to order lookup and renders refunded status safely", async () => {
  const orderId = new Types.ObjectId();
  const buyerId = new Types.ObjectId();
  const createdAt = new Date("2026-12-20T08:00:00.000Z");

  const orderDocument = {
    _id: orderId,
    orderNumber: "PM-REFUND-200",
    buyerId,
    buyerName: "Refund Buyer",
    buyerEmail: "refund@example.com",
    items: [
      {
        productId: new Types.ObjectId(),
        title: "Icon Pack",
        quantity: 1,
        regularPrice: 20,
        unitPrice: 20,
      },
    ],
    subtotal: 20,
    discountAmount: 0,
    totalAmount: 20,
    currency: "usd",
    paymentStatus: "refunded",
    orderStatus: "completed",
    createdAt,
    updatedAt: createdAt,
  };

  const paymentDocument = {
    _id: new Types.ObjectId(),
    transactionId: "TXN-REFUND-200",
    orderId,
    orderNumber: "PM-REFUND-200",
    buyerId,
    buyerEmail: "refund@example.com",
    gateway: "stripe",
    amount: 20,
    currency: "usd",
    status: "refunded",
    refundStatus: "refunded",
    refundTransactionId: "re_test_refund_200",
    stripePaymentIntentId: "pi_refund_200",
    validatedAt: new Date("2026-12-20T08:05:00.000Z"),
    validationDetails: {
      paymentStatus: "refunded",
      amountTotal: 20,
      verifiedSource: "verify-session",
    },
    createdAt,
    updatedAt: new Date("2026-12-21T08:00:00.000Z"),
  };

  const orderModel = OrderModel as unknown as { findById: unknown };
  const paymentModel = PaymentModel as unknown as {
    findById: unknown;
    findOne: unknown;
  };
  const userModel = UserModel as unknown as { findById: unknown };
  const originalOrderFindById = orderModel.findById;
  const originalPaymentFindById = paymentModel.findById;
  const originalPaymentFindOne = paymentModel.findOne;
  const originalUserFindById = userModel.findById;

  let findOneFilter: unknown = null;
  let findByIdCalls = 0;

  try {
    orderModel.findById = () => ({ lean: async () => orderDocument });
    paymentModel.findById = () => {
      findByIdCalls += 1;
      return { lean: async () => null };
    };
    paymentModel.findOne = (filter: unknown) => {
      findOneFilter = filter;
      return { sort: () => ({ lean: async () => paymentDocument }) };
    };
    userModel.findById = () => ({
      select: () => ({
        lean: async () => ({
          name: "Refund Buyer",
          email: "refund@example.com",
          phone: "",
          billingAddress: "",
        }),
      }),
    });

    const result = await getPaymentInvoiceForOrder(String(orderId));
    assert.ok(result);
    assert.equal(findByIdCalls, 0, "no paymentId on order should skip findById");
    assert.deepEqual(findOneFilter, {
      $or: [{ orderId }, { orderNumber: "PM-REFUND-200" }],
    });

    const pdf = renderPaymentInvoicePdf(result.data);
    const text = extractPdfText(pdf);
    for (const expected of [
      "REFUNDED",
      "REFUND STATUS",
      "Refunded",
      "TXN-REFUND-200",
      "pi_refund_200",
      "re_test_refund_200",
      "Not available",
    ]) {
      assert.ok(text.includes(expected), `PDF text should include ${expected}`);
    }
  } finally {
    orderModel.findById = originalOrderFindById;
    paymentModel.findById = originalPaymentFindById;
    paymentModel.findOne = originalPaymentFindOne;
    userModel.findById = originalUserFindById;
  }
});

test("invoice PDF shows clear fallbacks for unavailable optional payment fields", () => {
  const data = createInvoiceData({
    payment: {
      status: "failed",
      provider: "Stripe",
      method: "",
      transactionId: "TXN-FAILED-300",
    },
    verification: {
      transaction: "TXN-FAILED-300",
      order: "PM-TEST-100",
      gatewayStatus: "Failed",
      verificationSource: "Database record",
      validatedAt: null,
    },
  });
  const text = extractPdfText(generatePaymentInvoicePdf(data));
  for (const expected of [
    "FAILED",
    "PAYMENT METHOD",
    "PAYMENT PROVIDER / GATEWAY",
    "Not available",
    "TXN-FAILED-300",
  ]) {
    assert.ok(text.includes(expected), `PDF text should include ${expected}`);
  }
});

test("Stripe fulfillment extracts card brand, last4, charge reference, and paid time", async () => {
  const order: OrderRecordForFulfillment = {
    _id: "order-1",
    buyerEmail: "buyer@pixelmart.test",
    totalAmount: 45,
    paymentStatus: "pending",
    orderStatus: "pending",
    fulfillmentStatus: "none",
    fulfillmentLockUntil: null,
    stripeSessionId: "cs_test_123",
    items: [{ productId: "prod-1", quantity: 1, salesRecorded: false }],
  };

  let capturedPaymentParams: Record<string, unknown> | null = null;

  const store: FulfillmentStore = {
    async findOrderById(orderId) {
      return orderId === String(order._id) ? structuredClone(order) : null;
    },
    async acquireLease(orderId, _now, lockUntil) {
      if (orderId !== String(order._id)) return null;
      order.fulfillmentStatus = "processing";
      order.fulfillmentLockUntil = lockUntil;
      return structuredClone(order);
    },
    async releaseLease() {
      order.fulfillmentStatus = "none";
      order.fulfillmentLockUntil = null;
    },
    async markPaymentPaid(params) {
      capturedPaymentParams = params as unknown as Record<string, unknown>;
    },
    async incrementProductSales() {},
    async markOrderItemSalesRecorded() {},
    async finalizeOrderPaid(orderId, stripeSessionId) {
      if (orderId !== String(order._id)) return null;
      return {
        ...structuredClone(order),
        paymentStatus: "paid",
        orderStatus: "completed",
        fulfillmentStatus: "completed",
        stripeSessionId,
      };
    },
  };

  const stripeSession: StripeSessionLike = {
    id: "cs_test_123",
    payment_status: "paid",
    status: "complete",
    currency: "usd",
    amount_total: 4500,
    created: 1766500000,
    payment_method_types: ["card"],
    metadata: { orderId: "order-1" },
    customer_details: { email: "buyer@pixelmart.test" },
    payment_intent: {
      id: "pi_test_123",
      status: "succeeded",
      created: 1766500000,
      payment_method_types: ["card"],
      latest_charge: {
        id: "ch_test_123",
        created: 1766500010,
        paid: true,
        payment_method_details: {
          type: "card",
          card: { brand: "mastercard", last4: "4444" },
        },
      },
    },
  };

  const result = await fulfillPaidOrder({
    orderId: "order-1",
    stripeSession,
    verifiedSource: "verify-session",
    store,
  });

  assert.ok(result);
  assert.equal(result.paymentStatus, "paid");
  assert.ok(capturedPaymentParams);
  const params = capturedPaymentParams as {
    paymentIntentId: string;
    gatewayReferenceId?: string;
    paymentMethod?: string;
    cardBrand?: string;
    cardLast4?: string;
    paidAt?: Date | null;
  };
  assert.equal(params.paymentIntentId, "pi_test_123");
  assert.equal(params.gatewayReferenceId, "ch_test_123");
  assert.equal(params.paymentMethod, "card");
  assert.equal(params.cardBrand, "mastercard");
  assert.equal(params.cardLast4, "4444");
  assert.equal(params.paidAt?.toISOString(), new Date(1766500010 * 1000).toISOString());
});

test("Mongoose fulfillment store persists verified payment metadata fields", async () => {
  const paymentModel = PaymentModel as unknown as { updateOne: unknown };
  const originalUpdateOne = paymentModel.updateOne;
  let capturedFilter: unknown = null;
  let capturedUpdate: unknown = null;

  try {
    paymentModel.updateOne = async (filter: unknown, update: unknown) => {
      capturedFilter = filter;
      capturedUpdate = update;
      return { acknowledged: true };
    };

    const store = createMongooseStore();
    await store.markPaymentPaid({
      orderId: "order-1",
      stripeSessionId: "cs_test_123",
      paymentIntentId: "pi_test_123",
      validatedAt: new Date("2026-12-23T10:05:05.000Z"),
      paymentStatus: "paid",
      customerEmail: "buyer@example.com",
      amountTotal: 45,
      verifiedSource: "webhook",
      gatewayReferenceId: "ch_test_123",
      paymentMethod: "card",
      cardBrand: "visa",
      cardLast4: "4242",
      paidAt: new Date("2026-12-23T10:05:00.000Z"),
    });

    assert.deepEqual(capturedFilter, { orderId: "order-1" });
    const setFields = (capturedUpdate as { $set: Record<string, unknown> }).$set;
    assert.equal(setFields.status, "paid");
    assert.equal(setFields.stripePaymentIntentId, "pi_test_123");
    assert.equal(setFields.gatewayReferenceId, "ch_test_123");
    assert.equal(setFields.paymentMethod, "card");
    assert.equal(setFields.cardBrand, "visa");
    assert.equal(setFields.cardLast4, "4242");
    assert.equal(
      (setFields.paidAt as Date).toISOString(),
      "2026-12-23T10:05:00.000Z"
    );
  } finally {
    paymentModel.updateOne = originalUpdateOne;
  }
});
