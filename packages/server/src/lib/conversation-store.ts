import { db } from "@owlcode/database/client";
import type { Prisma } from "@owlcode/database";
import type { MessageStatus, Mode } from "@owlcode/database/enums";
import { randomUUID } from "node:crypto";

export type StoredMessagePart =
  | { type: "text" | "reasoning"; text: string }
  | {
      type: `tool-${string}`;
      toolCallId: string;
      input?: unknown;
      state?: "input-available" | "output-available" | "output-error";
      output?: unknown;
      errorText?: string;
    };

export type StoredChatMessage = {
  id: string;
  role: "user" | "assistant" | "error" | "USER" | "ASSISTANT" | "ERROR";
  parts?: StoredMessagePart[];
  content?: string;
  status?: MessageStatus;
  model?: string;
  mode?: Mode;
  metadata?: {
    mode?: Mode;
    model?: string;
    durationMs?: number;
    status?: MessageStatus;
  };
};

type SessionWithMessages = {
  messages: Prisma.JsonValue;
  chatMessages?: Array<{
    id: string;
    role: string;
    content: string;
    parts: Prisma.JsonValue;
    status: string | null;
    model: string | null;
    mode: string | null;
    metadata: Prisma.JsonValue | null;
    supersededAt: Date | null;
    sequence?: number;
  }>;
};

type NormalizedMessageRow = NonNullable<SessionWithMessages["chatMessages"]>[number];

export function recentChatMessages(limit = 200) {
  return {
    where: { supersededAt: null },
    orderBy: { sequence: "desc" as const },
    take: limit,
  };
}

export function readSessionMessages(session: SessionWithMessages, includeSuperseded = false): StoredChatMessage[] {
  if (session.chatMessages?.length) {
    return [...session.chatMessages]
      .filter((message) => includeSuperseded || message.supersededAt === null)
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
      .map((message) => ({
        id: message.id,
        role: message.role as StoredChatMessage["role"],
        content: message.content,
        parts: Array.isArray(message.parts) ? message.parts as StoredMessagePart[] : [],
        ...(message.status ? { status: message.status as MessageStatus } : {}),
        ...(message.model ? { model: message.model } : {}),
        ...(message.mode ? { mode: message.mode as Mode } : {}),
        ...(message.metadata && typeof message.metadata === "object"
          ? { metadata: message.metadata as StoredChatMessage["metadata"] }
          : {}),
      }));
  }
  return Array.isArray(session.messages) ? session.messages as StoredChatMessage[] : [];
}

export function shapeMessagePage(rows: NormalizedMessageRow[], limit: number) {
  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  return {
    messages: readSessionMessages({ messages: [], chatMessages: pageRows }),
    hasMore,
    nextCursor: hasMore && pageRows.length > 0
      ? String(pageRows.at(-1)!.sequence)
      : null,
  };
}

export async function findOwnedSessionWithRecentMessages(params: {
  sessionId: string;
  userId: string;
  limit?: number;
}) {
  return db.session.findUnique({
    where: { id: params.sessionId, userId: params.userId },
    include: { chatMessages: recentChatMessages(params.limit) },
  });
}

export async function getSessionMessagePage(params: {
  sessionId: string;
  userId: string;
  limit: number;
  beforeSequence?: number;
}) {
  const owned = await db.session.findUnique({
    where: { id: params.sessionId, userId: params.userId },
    select: { id: true },
  });
  if (!owned) return null;
  const rows = await db.chatMessage.findMany({
    where: {
      sessionId: params.sessionId,
      supersededAt: null,
      ...(params.beforeSequence === undefined ? {} : { sequence: { lt: params.beforeSequence } }),
    },
    orderBy: { sequence: "desc" },
    take: params.limit + 1,
  });
  return shapeMessagePage(rows, params.limit);
}

export async function getOwnedMessageById(params: {
  messageId: string;
  userId: string;
}) {
  return db.chatMessage.findFirst({
    where: { id: params.messageId, session: { userId: params.userId } },
  });
}

export async function updateOwnedMessageStatus(params: {
  messageId: string;
  userId: string;
  status: MessageStatus;
}) {
  return db.chatMessage.updateMany({
    where: { id: params.messageId, session: { userId: params.userId } },
    data: { status: params.status },
  });
}

export async function getAllOrderedSessionMessages(params: {
  sessionId: string;
  userId: string;
  includeSuperseded?: boolean;
}) {
  const session = await db.session.findUnique({
    where: { id: params.sessionId, userId: params.userId },
    include: {
      chatMessages: {
        where: params.includeSuperseded ? {} : { supersededAt: null },
        orderBy: { sequence: "asc" },
      },
    },
  });
  return session ? readSessionMessages(session, params.includeSuperseded) : null;
}

export async function acquireSessionGenerationLease(params: {
  sessionId: string;
  userId: string;
  ttlMs: number;
}) {
  const leaseId = randomUUID();
  const now = new Date();
  const acquired = await db.session.updateMany({
    where: {
      id: params.sessionId,
      userId: params.userId,
      OR: [
        { generationLeaseId: null },
        { generationLeaseExpiresAt: { lt: now } },
      ],
    },
    data: {
      generationLeaseId: leaseId,
      generationLeaseExpiresAt: new Date(now.getTime() + params.ttlMs),
    },
  });
  if (acquired.count !== 1) return null;
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    await db.session.updateMany({
      where: { id: params.sessionId, generationLeaseId: leaseId },
      data: { generationLeaseId: null, generationLeaseExpiresAt: null },
    });
  };
}

export async function appendSessionMessage(params: {
  sessionId: string;
  userId: string;
  message: StoredChatMessage;
  replyToId?: string;
  replacesId?: string;
}) {
  return db.$transaction(async (transaction) => {
    const session = await transaction.session.update({
      where: { id: params.sessionId, userId: params.userId },
      data: { nextMessageSequence: { increment: 1 } },
      select: { nextMessageSequence: true },
    });
    let replacesId = params.replacesId;
    if (params.replyToId && params.message.role.toLowerCase() === "assistant") {
      const previous = await transaction.chatMessage.findFirst({
        where: {
          sessionId: params.sessionId,
          replyToId: params.replyToId,
          role: "assistant",
          supersededAt: null,
        },
        orderBy: { sequence: "desc" },
        select: { id: true },
      });
      if (previous) {
        replacesId ??= previous.id;
        await transaction.chatMessage.updateMany({
          where: {
            sessionId: params.sessionId,
            replyToId: params.replyToId,
            role: "assistant",
            supersededAt: null,
          },
          data: { supersededAt: new Date() },
        });
      }
    }
    await transaction.chatMessage.create({
      data: {
        id: params.message.id,
        sessionId: params.sessionId,
        sequence: session.nextMessageSequence,
        role: params.message.role.toLowerCase(),
        content: params.message.content ?? "",
        parts: (params.message.parts ?? []) as Prisma.InputJsonValue,
        status: params.message.status,
        model: params.message.model,
        mode: params.message.mode,
        metadata: params.message.metadata as Prisma.InputJsonValue | undefined,
        replyToId: params.replyToId,
        replacesId,
      },
    });
    return params.message;
  });
}
