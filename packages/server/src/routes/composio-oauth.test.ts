import { describe, expect, mock, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { createOAuthHandoffStore } from "../lib/oauth-handoff";
import { createComposioOAuthRoutes } from "./composio-oauth";

function testApp(options: {
  now?: () => number;
  authenticate?: (token: string) => Promise<{ userId: string } | null>;
  complete?: (userId: string, sessionUri: string) => Promise<unknown>;
} = {}) {
  const store = createOAuthHandoffStore({ ttlMs: 600_000, now: options.now });
  const complete = mock(options.complete ?? (async () => ({ connected: true })));
  const app = new Hono().route("/oauth/composio/github", createComposioOAuthRoutes({
    store,
    config: () => ({
      frontendApi: "https://clerk.example",
      clientId: "client_public",
      callbackUrl: "https://api.example/oauth/composio/github/clerk-callback",
    }),
    exchangeCode: async () => "secret-browser-token",
    authenticateToken: options.authenticate ?? (async () => ({ userId: "user_a" })),
    completeConnection: complete as never,
  }));
  return { app, store, complete };
}

async function begin(app: Hono, sessionUri = "secret-session-uri") {
  const response = await app.request(`/oauth/composio/github/verifier?session_uri=${encodeURIComponent(sessionUri)}`);
  const location = response.headers.get("location");
  if (!location) throw new Error("Expected redirect");
  const state = new URL(location).searchParams.get("state");
  if (!state) throw new Error("Expected state");
  return { response, location, state };
}

describe("Composio browser OAuth handoff", () => {
  test("authenticates the browser before completing with the stored opaque URI", async () => {
    const { app, complete } = testApp();
    const { response, location, state } = await begin(app);
    expect(response.status).toBe(303);
    expect(location).not.toContain("secret-session-uri");

    const callback = await app.request(`/oauth/composio/github/clerk-callback?code=clerk-code&state=${state}`);
    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("/oauth/composio/github/success");
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith("user_a", "secret-session-uri", expect.any(AbortSignal));
  });

  test("rejects unauthenticated completion and consumes the handoff", async () => {
    const { app, complete } = testApp({ authenticate: async () => null });
    const { state } = await begin(app);
    const callback = `/oauth/composio/github/clerk-callback?code=clerk-code&state=${state}`;
    expect((await app.request(callback)).headers.get("location")).toBe("/oauth/composio/github/failure");
    expect((await app.request(callback)).headers.get("location")).toBe("/oauth/composio/github/failure");
    expect(complete).not.toHaveBeenCalled();
  });

  test("fails closed for expired, replayed, malformed, and cancelled callbacks", async () => {
    let now = 1_000;
    const { app, complete } = testApp({ now: () => now });
    const first = await begin(app);
    now += 600_001;
    expect((await app.request(`/oauth/composio/github/clerk-callback?code=x&state=${first.state}`)).headers.get("location"))
      .toBe("/oauth/composio/github/failure");

    const second = await begin(app);
    expect((await app.request(`/oauth/composio/github/clerk-callback?error=access_denied&state=${second.state}`)).headers.get("location"))
      .toBe("/oauth/composio/github/failure");
    expect((await app.request(`/oauth/composio/github/clerk-callback?code=x&state=${second.state}`)).headers.get("location"))
      .toBe("/oauth/composio/github/failure");
    expect((await app.request("/oauth/composio/github/verifier?session_uri=x&state=tampered")).status).toBe(400);
    expect((await app.request("/oauth/composio/github/verifier?session_uri=one&session_uri=two")).status).toBe(400);
    expect(complete).not.toHaveBeenCalled();
  });

  test("does not emit callback secrets in responses, redirects, or console logs", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { app } = testApp();
      const { location, state } = await begin(app, "do-not-log-session-uri");
      const callback = await app.request(`/oauth/composio/github/clerk-callback?code=do-not-log-code&state=${state}`);
      const rendered = `${location}\n${callback.headers.get("location")}\n${await callback.text()}`;
      expect(rendered).not.toContain("do-not-log-session-uri");
      expect(rendered).not.toContain("do-not-log-code");
      expect(JSON.stringify([...info.mock.calls, ...error.mock.calls])).not.toContain("do-not-log");
    } finally {
      info.mockRestore();
      error.mockRestore();
    }
  });
});
