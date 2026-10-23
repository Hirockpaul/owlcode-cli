import { randomBytes } from "node:crypto";

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_MAX_PENDING = 100;

type Handoff = {
  sessionUri: string;
  pkceVerifier: string;
  expiresAt: number;
};

function randomBase64Url(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

export function createOAuthHandoffStore(options: {
  ttlMs?: number;
  maxPending?: number;
  now?: () => number;
} = {}) {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
  const now = options.now ?? Date.now;
  const pending = new Map<string, Handoff>();

  const purgeExpired = () => {
    const current = now();
    for (const [state, handoff] of pending) {
      if (handoff.expiresAt <= current) pending.delete(state);
    }
  };

  return {
    create(sessionUri: string) {
      purgeExpired();
      if (pending.size >= maxPending) throw new Error("Too many pending authorization callbacks");
      const state = randomBase64Url();
      const pkceVerifier = randomBase64Url();
      pending.set(state, { sessionUri, pkceVerifier, expiresAt: now() + ttlMs });
      return { state, pkceVerifier };
    },
    consume(state: string) {
      const handoff = pending.get(state);
      pending.delete(state);
      if (!handoff || handoff.expiresAt <= now()) return null;
      return handoff;
    },
    size() {
      purgeExpired();
      return pending.size;
    },
  };
}

export const githubOAuthHandoffs = createOAuthHandoffStore();
