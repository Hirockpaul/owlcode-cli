import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import{ z} from "zod"
import {db} from "@owlcode/database/client"
import{Mode, MessageStatus, } from "@owlcode/database/enums"
import { clientToolResultSchema } from "@owlcode/shared";
import { isSupportedChatModel } from "../lib/model";
import type { AuthenticatedEnv } from "../middleware/require-auth";
import { randomUUID } from "node:crypto";
import { submitClientToolResult } from "../lib/client-tool-bridge";
import { RESOURCE_LIMITS } from "../lib/resource-limits";
import { generationLimiter, GenerationLimitError } from "../lib/generation-limiter";
import {
    appendSessionMessage,
    acquireSessionGenerationLease,
    findOwnedSessionWithRecentMessages,
    readSessionMessages,
    type StoredChatMessage,
} from "../lib/conversation-store";
import {
    buildConversationHistory,
    getLatestUserMessageIndex,
    getResumableUserMessage,
} from "../services/chat/conversation-context";
import { orchestrateChatGeneration } from "../services/chat/chat-orchestrator";
import { streamChat } from "../services/chat/stream-manager";

import { requireCreditsBalance } from "../middleware/require-credits-balance";

export const submitSchema = z.object ({
    content: z.string().min(1).max(RESOURCE_LIMITS.maxPromptCharacters),
    mode: z.enum(Mode),
    model: z.string().refine(isSupportedChatModel,"Unsupported model"),
    messageId: z.string().uuid().optional(),
});

const submitValidator = zValidator("json", submitSchema, (result, c) => {
    if(!result.success) {
        return c.json({
            error: "Invalid request body",
            issues: result.error.issues.map((issue) => ({
                path: issue.path.join("."),
                message: issue.message,
            })),
        }, 400);
    }
})

const clientToolResultValidator = zValidator("json", clientToolResultSchema, (result, c) => {
    if(!result.success) {
        return c.json({error: "Invalid local tool result"}, 400);
    }
})

function getSessionCwd(session: unknown) {
    return (session as {cwd?: string | null}).cwd ?? null;
}

async function acquireGeneration(userId: string, sessionId: string) {
    let releaseLocal: (() => void) | undefined;
    try {
        releaseLocal = generationLimiter.acquire(userId, sessionId);
    } catch (error) {
        if (error instanceof GenerationLimitError) return error;
        throw error;
    }
    try {
        const releaseLease = await acquireSessionGenerationLease({
            userId,
            sessionId,
            ttlMs: RESOURCE_LIMITS.generationTimeoutMs + 30_000,
        });
        if (!releaseLease) {
            releaseLocal();
            return new GenerationLimitError("session");
        }
        let released = false;
        return async () => {
            if (released) return;
            released = true;
            releaseLocal?.();
            await releaseLease();
        };
    } catch (error) {
        releaseLocal();
        throw error;
    }
}

const app = new Hono<AuthenticatedEnv>()

  .post("/:sessionId/tool-results", clientToolResultValidator, async (c) => {
    const sessionId = c.req.param("sessionId");
    const userId = c.get("userId");
    const data = c.req.valid("json");

    const accepted = submitClientToolResult({
      ...data,
      sessionId,
      userId,
    });

    if(!accepted) {
      return c.json({error: "Local tool call is no longer active"}, 404);
    }

    return c.json({accepted: true}, 202);
  })
 
  .post("/:sessionId/regenerate" , requireCreditsBalance, async (c) => {
    const sessionId = c.req.param("sessionId")
    const userId = c.get("userId")

    const session = await findOwnedSessionWithRecentMessages({ sessionId, userId });

     if(!session) {
        return c.json({error: "Session not found"},404);
    }

    let sessionMessages = readSessionMessages(session);
    let latestUserIndex = getLatestUserMessageIndex(sessionMessages);
    let recoveredUserMessage: StoredChatMessage | undefined;

    if(latestUserIndex === -1) {
        const retryPayload = submitSchema.safeParse(
            await c.req.json().catch(() => null),
        );
        if(!retryPayload.success) {
            return c.json({error: "Session has no user message to regenerate from"},409)
        }

        recoveredUserMessage = {
            id: retryPayload.data.messageId ?? randomUUID(),
            role: "user",
            status: MessageStatus.COMPLETE,
            model: retryPayload.data.model,
            content: retryPayload.data.content,
            parts: [{type: "text", text: retryPayload.data.content}],
            mode: retryPayload.data.mode,
            metadata: {
                mode: retryPayload.data.mode,
                model: retryPayload.data.model,
                status: MessageStatus.COMPLETE,
            },
        };
        sessionMessages = [recoveredUserMessage];
        latestUserIndex = 0;
    }

    const userMessage = sessionMessages[latestUserIndex]!;
    const regenerateModel = userMessage.model ?? userMessage.metadata?.model;
    const regenerateMode = userMessage.mode ?? userMessage.metadata?.mode;

    if(!regenerateModel || !regenerateMode) {
        return c.json({error: "Session user message is missing model or mode"},409)
    }

    if(!isSupportedChatModel(regenerateModel)) {
        return c.json({error: `Session user unsupported model: ${regenerateModel}`},409)
    }

    const generation = await acquireGeneration(userId, sessionId);
    if (generation instanceof GenerationLimitError) return c.json({ error: generation.message }, 429);

    const trimmedMessages = sessionMessages.slice(0, latestUserIndex + 1);
    try {
        if (recoveredUserMessage) {
            await appendSessionMessage({ sessionId, userId, message: recoveredUserMessage });
        }
    } catch (error) {
        await generation();
        throw error;
    }

    const history = buildConversationHistory(trimmedMessages);
    const abortController = new AbortController();

    return streamChat(c, {
        abortController,
        release: generation,
        run: (stream) => orchestrateChatGeneration(stream, {
            sessionId,
            userId,
            model: regenerateModel,
            cwd: getSessionCwd(session),
            history,
            mode: regenerateMode,
            abortController,
            clientToolsEnabled: c.req.header("X-OwlCode-Local-Tools") === "1",
            responseToId: userMessage.id,
        }),
    });
  })

  .post("/:sessionId/resume" , requireCreditsBalance, async (c) => {
    const sessionId = c.req.param("sessionId")
    const userId = c.get("userId")

    const session = await findOwnedSessionWithRecentMessages({ sessionId, userId });

     if(!session) {
        return c.json({error: "Session not found"},404);
    }
    const sessionMessages = readSessionMessages(session);
    const resumableMessage = getResumableUserMessage(sessionMessages)
    if(!resumableMessage) {
        return c.json({error: "Session has no pending user message to resume"},409)
    }

    const resumableModel = resumableMessage.model;
    const resumableMode = resumableMessage.mode;

    if(!resumableModel || !resumableMode) {
        return c.json({error: "Session pending user message is missing model or mode"},409)
    }
   
    if(!isSupportedChatModel(resumableModel)) {
        return c.json({error: `Session user unsupported model: ${resumableModel}`},409)
    }

    const generation = await acquireGeneration(userId, sessionId);
    if (generation instanceof GenerationLimitError) return c.json({ error: generation.message }, 429);

    const history = buildConversationHistory(sessionMessages);
    const abortController = new AbortController();
    
    return streamChat(c, {
        abortController,
        release: generation,
        run: (stream) => orchestrateChatGeneration(stream, {
            sessionId,
            userId,
            model: resumableModel,
            cwd: getSessionCwd(session),
            history,
            mode: resumableMode,
            abortController,
            clientToolsEnabled: c.req.header("X-OwlCode-Local-Tools") === "1",
            responseToId: resumableMessage.id,
        }),
    });
  })  

 .post("/:sessionId", requireCreditsBalance, submitValidator, async (c) => {
    const sessionId =  c.req.param("sessionId");
    const userId = c.get("userId")

    const session = await findOwnedSessionWithRecentMessages({ sessionId, userId });

    if(!session) {
        return c.json({error: "Session not found"},404);
    }

    const data = c.req.valid("json");

    if (data.messageId) {
        const existingMessage = await db.chatMessage.findUnique({
            where: { id: data.messageId },
            select: { sessionId: true },
        });
        if (existingMessage) {
            return c.json({
                error: existingMessage.sessionId === sessionId
                    ? "Message has already been submitted"
                    : "Message identifier is already in use",
            }, 409);
        }
    }

    const generation = await acquireGeneration(userId, sessionId);
    if (generation instanceof GenerationLimitError) return c.json({ error: generation.message }, 429);

    const sessionMessages = readSessionMessages(session);
    const userMessage: StoredChatMessage = {
        id: data.messageId ?? randomUUID(),
        role:"user",
        status:MessageStatus.COMPLETE,
        model: data.model,
        content : data.content,
        parts: [{type: "text", text: data.content}],
        mode:data.mode,
        metadata: {
            mode: data.mode,
            model: data.model,
            status: MessageStatus.COMPLETE,
        },
    };

    try {
        await appendSessionMessage({ sessionId, userId, message: userMessage });
    } catch (error) {
        await generation();
        throw error;
    }

    const history =buildConversationHistory([
        ...sessionMessages,
        userMessage,
    ])

    const abortController = new AbortController();

    return streamChat(c, {
        abortController,
        release: generation,
        run: (stream) => orchestrateChatGeneration(stream, {
            sessionId,
            userId,
            model: data.model,
            cwd: getSessionCwd(session),
            history,
            mode: data.mode,
            abortController,
            clientToolsEnabled: c.req.header("X-OwlCode-Local-Tools") === "1",
            responseToId: userMessage.id,
        }),
    });
 });

 export default app;
