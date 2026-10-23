import { createMiddleware } from "hono/factory";

type Entry = { count: number; resetAt: number };

export function createRateLimit(options: {
  limit: number;
  windowMs?: number;
  key: (context: any) => string | null;
  now?: () => number;
}) {
  const entries = new Map<string, Entry>();
  const windowMs = options.windowMs ?? 60_000;
  const now = options.now ?? Date.now;

  return createMiddleware(async (c, next) => {
    const key = options.key(c);
    if (!key) return next();
    const timestamp = now();
    let entry = entries.get(key);
    if (!entry || timestamp >= entry.resetAt) {
      entry = { count: 0, resetAt: timestamp + windowMs };
      entries.set(key, entry);
    }
    entry.count += 1;
    c.header("RateLimit-Limit", String(options.limit));
    c.header("RateLimit-Remaining", String(Math.max(0, options.limit - entry.count)));
    c.header("RateLimit-Reset", String(Math.ceil(entry.resetAt / 1000)));
    if (entry.count > options.limit) {
      c.header("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - timestamp) / 1000))));
      return c.json({ error: "Rate limit exceeded" }, 429);
    }
    await next();
  });
}

export function trustedClientIp(request: Request) {
  // Bun's server Request does not expose the peer address. Only honor forwarded
  // addresses when the deployment explicitly declares a trusted proxy.
  if (process.env.OWLCODE_TRUST_PROXY === "1") {
    return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
      ?? request.headers.get("x-real-ip")?.trim()
      ?? null;
  }
  return null;
}

