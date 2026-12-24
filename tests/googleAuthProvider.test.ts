import assert from "node:assert/strict";
import test from "node:test";
import { resolveGoogleSocialProvider } from "../src/lib/auth.js";

function withEnv(updates: Record<string, string | undefined>, fn: () => void): void {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(updates)) {
    previous[key] = process.env[key];
    if (updates[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = updates[key];
    }
  }
  try {
    fn();
  } finally {
    for (const key of Object.keys(updates)) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  }
}

test("resolveGoogleSocialProvider registers google when runtime credentials are present", () => {
  withEnv(
    {
      GOOGLE_CLIENT_ID: "google-client-id.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "google-client-secret",
    },
    () => {
      const provider = resolveGoogleSocialProvider();
      assert.ok(provider);
      assert.equal(provider.google.clientId, "google-client-id.apps.googleusercontent.com");
      assert.equal(provider.google.clientSecret, "google-client-secret");
      assert.match(provider.google.redirectURI, /\/api\/auth\/callback\/google$/);
    }
  );
});

test("resolveGoogleSocialProvider returns null unless both Google credentials exist", () => {
  withEnv(
    { GOOGLE_CLIENT_ID: "google-client-id", GOOGLE_CLIENT_SECRET: undefined },
    () => {
      assert.equal(resolveGoogleSocialProvider(), null);
    }
  );
  withEnv(
    { GOOGLE_CLIENT_ID: "   ", GOOGLE_CLIENT_SECRET: "google-client-secret" },
    () => {
      assert.equal(resolveGoogleSocialProvider(), null);
    }
  );
});
