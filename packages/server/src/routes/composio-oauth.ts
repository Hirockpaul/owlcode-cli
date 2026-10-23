import { Hono } from "hono";
import { z } from "zod";
import { authenticateOAuthToken } from "../lib/auth";
import { githubOAuthHandoffs } from "../lib/oauth-handoff";
import { completeGithubConnection } from "../integrations/composio-github";

const verifierSchema = z.object({
  session_uri: z.string().trim().min(1).max(4096),
}).strict();
const clerkReturnSchema = z.union([
  z.object({ code: z.string().min(1).max(4096), state: z.string().min(40).max(256) }).strict(),
  z.object({ error: z.string().min(1).max(256), state: z.string().min(40).max(256) }).strict(),
]);

function configuredBrowserOAuth() {
  const frontendApi = process.env.CLERK_FRONTEND_API;
  const clientId = process.env.CLERK_OAUTH_CLIENT_ID;
  const publicApi = process.env.OWLCODE_PUBLIC_API_URL;
  if (!frontendApi || !clientId || !publicApi) throw new Error("Browser OAuth handoff is not configured");
  const publicUrl = new URL(publicApi);
  if (publicUrl.protocol !== "https:") throw new Error("Browser OAuth handoff requires a public HTTPS API URL");
  return {
    frontendApi: new URL(frontendApi).origin,
    clientId,
    callbackUrl: new URL("/oauth/composio/github/clerk-callback", publicUrl).toString(),
  };
}

async function pkceChallenge(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return Buffer.from(digest).toString("base64url");
}

async function exchangeClerkCode(params: {
  code: string;
  verifier: string;
  signal: AbortSignal;
}) {
  const config = configuredBrowserOAuth();
  const response = await fetch(`${config.frontendApi}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: config.callbackUrl,
      client_id: config.clientId,
      code_verifier: params.verifier,
    }),
    signal: params.signal,
  });
  if (!response.ok) throw new Error("Clerk browser authorization failed");
  const body = await response.json() as { access_token?: unknown };
  if (typeof body.access_token !== "string" || !body.access_token) {
    throw new Error("Clerk browser authorization failed");
  }
  return body.access_token;
}

function noStore(c: { header(name: string, value: string): void }) {
  c.header("Cache-Control", "no-store, max-age=0");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Robots-Tag", "noindex, nofollow");
}

function uniqueQuery(url: string) {
  const params = new URL(url).searchParams;
  for (const key of new Set(params.keys())) {
    if (params.getAll(key).length !== 1) return null;
  }
  return Object.fromEntries(params);
}

export function createComposioOAuthRoutes(dependencies: {
  store?: typeof githubOAuthHandoffs;
  config?: typeof configuredBrowserOAuth;
  exchangeCode?: typeof exchangeClerkCode;
  authenticateToken?: typeof authenticateOAuthToken;
  completeConnection?: typeof completeGithubConnection;
} = {}) {
  const store = dependencies.store ?? githubOAuthHandoffs;
  const getConfig = dependencies.config ?? configuredBrowserOAuth;
  const exchangeCode = dependencies.exchangeCode ?? exchangeClerkCode;
  const authenticateToken = dependencies.authenticateToken ?? authenticateOAuthToken;
  const completeConnection = dependencies.completeConnection ?? completeGithubConnection;

  return new Hono()
  .get("/verifier", async (c) => {
    noStore(c);
    const parsed = verifierSchema.safeParse(uniqueQuery(c.req.url));
    if (!parsed.success) return c.text("Invalid authorization callback", 400);
    let handoff;
    try {
      handoff = store.create(parsed.data.session_uri);
      const config = getConfig();
      const authorizeUrl = new URL(`${config.frontendApi}/oauth/authorize`);
      authorizeUrl.searchParams.set("response_type", "code");
      authorizeUrl.searchParams.set("client_id", config.clientId);
      authorizeUrl.searchParams.set("redirect_uri", config.callbackUrl);
      authorizeUrl.searchParams.set("scope", "openid email profile");
      authorizeUrl.searchParams.set("state", handoff.state);
      authorizeUrl.searchParams.set("prompt", "login");
      authorizeUrl.searchParams.set("code_challenge", await pkceChallenge(handoff.pkceVerifier));
      authorizeUrl.searchParams.set("code_challenge_method", "S256");
      return c.redirect(authorizeUrl.toString(), 303);
    } catch {
      if (handoff) store.consume(handoff.state);
      return c.redirect("/oauth/composio/github/failure", 303);
    }
  })
  .get("/clerk-callback", async (c) => {
    noStore(c);
    const parsed = clerkReturnSchema.safeParse(uniqueQuery(c.req.url));
    if (!parsed.success) return c.redirect("/oauth/composio/github/failure", 303);
    const handoff = store.consume(parsed.data.state);
    if (!handoff || "error" in parsed.data) return c.redirect("/oauth/composio/github/failure", 303);

    try {
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(15_000)]);
      const token = await exchangeCode({
        code: parsed.data.code,
        verifier: handoff.pkceVerifier,
        signal,
      });
      const auth = await authenticateToken(token);
      if (!auth) return c.redirect("/oauth/composio/github/failure", 303);
      await completeConnection(auth.userId, handoff.sessionUri, signal);
      return c.redirect("/oauth/composio/github/success", 303);
    } catch {
      return c.redirect("/oauth/composio/github/failure", 303);
    }
  })
  .get("/success", (c) => {
    noStore(c);
    return c.text("GitHub connected. You can close this tab.");
  })
  .get("/failure", (c) => {
    noStore(c);
    return c.text("GitHub authorization was not completed. Return to OwlCode and try again.", 400);
  });
}

export default createComposioOAuthRoutes();
