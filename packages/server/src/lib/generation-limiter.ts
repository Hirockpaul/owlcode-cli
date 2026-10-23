import { RESOURCE_LIMITS } from "./resource-limits";

export class GenerationLimitError extends Error {
  constructor(public readonly scope: "user" | "session") {
    super(scope === "session"
      ? "Session already has an active generation"
      : "User has too many active generations");
  }
}

export function createGenerationLimiter(options: { perUser: number; perSession: number }) {
  const users = new Map<string, number>();
  const sessions = new Map<string, number>();

  function acquire(userId: string, sessionId: string) {
    if ((sessions.get(sessionId) ?? 0) >= options.perSession) throw new GenerationLimitError("session");
    if ((users.get(userId) ?? 0) >= options.perUser) throw new GenerationLimitError("user");
    users.set(userId, (users.get(userId) ?? 0) + 1);
    sessions.set(sessionId, (sessions.get(sessionId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const userCount = (users.get(userId) ?? 1) - 1;
      const sessionCount = (sessions.get(sessionId) ?? 1) - 1;
      if (userCount <= 0) users.delete(userId); else users.set(userId, userCount);
      if (sessionCount <= 0) sessions.delete(sessionId); else sessions.set(sessionId, sessionCount);
    };
  }

  return { acquire, counts: () => ({ users: new Map(users), sessions: new Map(sessions) }) };
}

export const generationLimiter = createGenerationLimiter({
  perUser: RESOURCE_LIMITS.maxConcurrentGenerationsPerUser,
  perSession: RESOURCE_LIMITS.maxConcurrentGenerationsPerSession,
});

