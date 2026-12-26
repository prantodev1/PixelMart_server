import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import app from "../src/app.js";
import { resolveCorsOrigins } from "../src/config/env.js";
import { errorHandler } from "../src/middlewares/errorHandler.js";

function captureErrorResponse(err: unknown) {
  let statusCode = 0;
  let payload: Record<string, unknown> | null = null;
  const res = {
    headersSent: false,
    locals: { requestId: "req-test-123" },
    destroy() {},
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: Record<string, unknown>) {
      payload = body;
      return this;
    },
  } as unknown as Response;

  errorHandler(err as Error, {} as Request, res, (() => {}) as NextFunction);
  return { statusCode, payload };
}

test("errorHandler maps Mongoose cast, validation, and duplicate-key errors to client statuses", () => {
  const cast = captureErrorResponse(
    new mongoose.Error.CastError("ObjectId", "not-an-object-id", "productId")
  );
  assert.equal(cast.statusCode, 400);
  assert.match(String(cast.payload?.message), /productId/);

  const validationError = new mongoose.Error.ValidationError();
  validationError.addError(
    "name",
    new mongoose.Error.ValidatorError({
      message: "Name is required",
      path: "name",
      type: "required",
    })
  );
  const validation = captureErrorResponse(validationError);
  assert.equal(validation.statusCode, 400);
  assert.equal(validation.payload?.message, "Name is required");

  const duplicate = captureErrorResponse(
    Object.assign(new Error("E11000 duplicate key"), { code: 11000 })
  );
  assert.equal(duplicate.statusCode, 409);
  assert.match(String(duplicate.payload?.message), /already exists/);

  const unknown = captureErrorResponse(new Error("unexpected failure"));
  assert.equal(unknown.statusCode, 500);
  assert.equal(unknown.payload?.requestId, "req-test-123");
  assert.equal(duplicate.payload?.requestId, "req-test-123");
});

test("resolveCorsOrigins normalizes, deduplicates, and falls back to localhost", () => {
  assert.deepEqual(
    resolveCorsOrigins(
      "https://app.pixelmart.test/",
      "https://preview.pixelmart.test, https://app.pixelmart.test , "
    ),
    ["https://app.pixelmart.test", "https://preview.pixelmart.test"]
  );
  assert.deepEqual(resolveCorsOrigins("", undefined), ["http://localhost:3000"]);
});

test("CORS preflight allows configured client origin and rejects unknown origins", async () => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };

  const preflight = (origin: string) =>
    new Promise<http.IncomingHttpHeaders>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: address.port,
          path: "/api/products",
          method: "OPTIONS",
          headers: {
            Origin: origin,
            "Access-Control-Request-Method": "GET",
          },
        },
        (res) => {
          res.resume();
          resolve(res.headers);
        }
      );
      req.on("error", reject);
      req.end();
    });

  try {
    const allowedHeaders = await preflight("http://localhost:3000");
    assert.equal(allowedHeaders["access-control-allow-origin"], "http://localhost:3000");

    const rejectedHeaders = await preflight("https://evil.example.test");
    assert.equal(rejectedHeaders["access-control-allow-origin"], undefined);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("responses include a server-generated request ID and 404 errors echo it", async () => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };

  const request = (path: string, headers: http.OutgoingHttpHeaders = {}) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>(
      (resolve, reject) => {
        const req = http.request(
          { host: "127.0.0.1", port: address.port, path, method: "GET", headers },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
              body += chunk;
            });
            res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
          }
        );
        req.on("error", reject);
        req.end();
      }
    );

  try {
    const missing = await request("/route-that-does-not-exist", {
      "X-Request-Id": "client-supplied-id",
    });
    assert.equal(missing.status, 404);
    const headerId = missing.headers["x-request-id"];
    assert.equal(typeof headerId, "string");
    assert.notEqual(headerId, "client-supplied-id");
    assert.match(String(headerId), /^[0-9a-f-]{36}$/);
    const payload = JSON.parse(missing.body) as { requestId?: string };
    assert.equal(payload.requestId, headerId);

    const root = await request("/");
    assert.equal(root.status, 200);
    assert.match(String(root.headers["x-request-id"]), /^[0-9a-f-]{36}$/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
