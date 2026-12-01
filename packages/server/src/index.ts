import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { bodyLimit } from "hono/body-limit";
import { getConnInfo } from "hono/bun";

import { requireAuth } from "./middleware/require-auth";
import sessions from "./routes/sessions";
import chat from "./routes/chat";
import auth from "./routes/auth";
import billing from "./routes/billing";
import downloads from "./routes/downloads";
import integrations from "./routes/integrations";
import composioOAuth from "./routes/composio-oauth";
import webhooks from "./routes/webhooks";
import email from "./modules/email/routes";
import emailWebhook from "./modules/email/webhook";
import { validateEmailConfiguration } from "./modules/email/config";
import { RESOURCE_LIMITS } from "./lib/resource-limits";
import { createRateLimit, trustedClientIp } from "./middleware/rate-limit";

export const app = new Hono();

validateEmailConfiguration();

app.use("*", bodyLimit({
  maxSize: RESOURCE_LIMITS.maxRequestBytes,
  onError: (c) => c.json({ error: `Request body exceeds the ${RESOURCE_LIMITS.maxRequestBytes} byte limit` }, 413),
}));

app.use("*", createRateLimit({
  limit: RESOURCE_LIMITS.unauthenticatedRequestsPerMinute,
  key: (c) => {
    const forwarded = trustedClientIp(c.req.raw);
    const direct = getConnInfo(c).remote.address;
    return forwarded ?? direct ?? null;
  },
}));

app.get("/health", (c) =>
  c.json({ status: "ok", service: "owlcode-api" })
);

// Public bootstrap document for installed CLIs. Do not add server secrets here.
app.get("/.well-known/owlcode.json", (c) => {
  const apiUrl = process.env.OWLCODE_PUBLIC_API_URL;
  const frontendApi = process.env.CLERK_FRONTEND_API;
  const oauthClientId = process.env.CLERK_OAUTH_CLIENT_ID;

  if (!apiUrl || !frontendApi || !oauthClientId) {
    return c.json({ error: "Public CLI configuration is not configured" }, 503);
  }

  c.header("Cache-Control", "public, max-age=300");
  return c.json({ apiUrl, clerk: { frontendApi, oauthClientId } });
});

app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ 
      error: error.message || "Request failed",
    }, error.status);
  };

  console.error("Unhandled server error", error);
  return c.json({ error: "Internal server error" }, 500);
});

app.use("/sessions/*", requireAuth);
app.use("/chat/*", requireAuth);
app.use("/billing/checkout", requireAuth);
app.use("/billing/portal", requireAuth);
app.use("/integrations/*", requireAuth);
app.use("/email/*", requireAuth);

app.use("/sessions/*", createRateLimit({
  limit: RESOURCE_LIMITS.authenticatedRequestsPerMinute,
  key: (c) => c.get("userId") ?? null,
}));
app.use("/chat/*", createRateLimit({
  limit: RESOURCE_LIMITS.authenticatedRequestsPerMinute,
  key: (c) => c.get("userId") ?? null,
}));
app.use("/billing/checkout", createRateLimit({
  limit: RESOURCE_LIMITS.authenticatedRequestsPerMinute,
  key: (c) => c.get("userId") ?? null,
}));
app.use("/billing/portal", createRateLimit({
  limit: RESOURCE_LIMITS.authenticatedRequestsPerMinute,
  key: (c) => c.get("userId") ?? null,
}));
app.use("/integrations/*", createRateLimit({
  limit: RESOURCE_LIMITS.authenticatedRequestsPerMinute,
  key: (c) => c.get("userId") ?? null,
}));
app.use("/email/*", createRateLimit({
  limit: RESOURCE_LIMITS.authenticatedRequestsPerMinute,
  key: (c) => c.get("userId") ?? null,
}));

const routes = app
  .route("/webhooks", webhooks)
  .route("/webhooks/resend", emailWebhook)
  .route("/auth", auth)
  .route("/oauth/composio/github", composioOAuth)
  .route("/downloads", downloads)
  .route("/integrations", integrations)
  .route("/email", email)
  .route("/billing", billing)
  .route("/sessions", sessions)
  .route("/chat", chat);

export type AppType = typeof routes;

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port number");
}

const hostname = "0.0.0.0";
console.info(`OwlCode API configured to listen on ${hostname}:${port}`);

// idleTimeout must be high, otherwise LLM tool calls might not complete.
export default {
  port,
  hostname,
  fetch: app.fetch,
  idleTimeout: 255,
  development: process.env.NODE_ENV !== "production",
};
