import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { createApp } from "../src/app.js";

function createStubApp() {
  return createApp({
    ensureInitialized: async () => ({
      connected: true,
      database: "pixelmart",
      reuseExistingConnection: true,
    }),
  });
}

test("authenticated API routes send no-store headers and a request ID", async () => {
  const server = http.createServer(createStubApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };

  try {
    const res = await fetch(`http://127.0.0.1:${address.port}/api/wishlist`);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.match(String(res.headers.get("x-request-id")), /^[0-9a-f-]{36}$/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("payment routes enforce a stricter rate limit and return a JSON 429", async () => {
  const server = http.createServer(createStubApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };

  try {
    const url = `http://127.0.0.1:${address.port}/api/orders/verify-payment`;
    let lastStatus = 0;
    let lastBody: { success?: boolean; message?: string } | null = null;

    for (let attempt = 0; attempt < 31; attempt += 1) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      lastStatus = res.status;
      if (attempt === 0) {
        assert.equal(res.status, 401);
      }
      if (attempt === 30) {
        lastBody = (await res.json()) as { success?: boolean; message?: string };
        assert.equal(res.headers.get("ratelimit-policy"), "30;w=900");
      }
    }

    assert.equal(lastStatus, 429);
    assert.equal(lastBody?.success, false);
    assert.match(String(lastBody?.message), /Too many payment requests/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
