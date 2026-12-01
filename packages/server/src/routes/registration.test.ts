import { describe, expect, test } from "bun:test";
import { app } from "../index";

const testEnv = {
  server: {
    requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 12345 }),
  },
};

function request(path: string, init?: RequestInit) {
  return app.fetch(new Request(`http://localhost${path}`, init), testEnv as never);
}

describe("server route registration", () => {
  test("keeps health checks available", async () => {
    const response = await request("/health");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok", service: "owlcode-api" });
  });

  test("mounts the public Composio browser routes at the documented prefix", async () => {
    const success = await request("/oauth/composio/github/success");
    expect(success.status).toBe(200);
    expect(success.headers.get("cache-control")).toContain("no-store");

    const malformedVerifier = await request("/oauth/composio/github/verifier");
    expect(malformedVerifier.status).toBe(400);

    const malformedClerkCallback = await request("/oauth/composio/github/clerk-callback");
    expect(malformedClerkCallback.status).toBe(303);
    expect(malformedClerkCallback.headers.get("location")).toBe("/oauth/composio/github/failure");
  });

  test("mounts GitHub integration routes behind Clerk authentication", async () => {
    const status = await request("/integrations/github");
    expect(status.status).toBe(401);

    const connect = await request("/integrations/github/connect", { method: "POST" });
    expect(connect.status).toBe(401);
  });

  test("mounts Zoye routes behind Clerk authentication and the Resend webhook publicly", async () => {
    expect((await request("/email/status")).status).toBe(401);
    expect((await request("/email/drafts")).status).toBe(401);
    expect((await request("/webhooks/resend", { method: "POST", body: "{}" })).status).toBe(503);
  });
});
