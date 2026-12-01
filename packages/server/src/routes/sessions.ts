import { Hono } from "hono";
// import { HTTPException } from "hono/http-exception";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { db } from "@owlcode/database/client";

import type { AuthenticatedEnv } from "../middleware/require-auth";
import { requireCreditsBalance } from "../middleware/require-credits-balance";
import {
  findOwnedSessionWithRecentMessages,
  getSessionMessagePage,
  shapeMessagePage,
} from "../lib/conversation-store";


const createSessionSchema = z.object({
  title: z.string(),
  cwd: z.string().optional(),
});

const createSessionValidator = zValidator(
  "json", createSessionSchema, (result, c) => {
  if (!result.success) {
    return c.json({ error: "Invalid request body" }, 400);
  }
});

const messagePageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().positive().optional(),
});

const app = new Hono<AuthenticatedEnv>()
  .get("/", async (c) => {
    const userId = c.get("userId");

    const sessions = await db.session.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        createdAt: true,
      },
    });

    return c.json(sessions);
  })
  .get("/:id/messages", zValidator("query", messagePageSchema), async (c) => {
    const page = await getSessionMessagePage({
      sessionId: c.req.param("id"),
      userId: c.get("userId"),
      limit: c.req.valid("query").limit,
      beforeSequence: c.req.valid("query").before,
    });
    return page ? c.json(page) : c.json({ error: "Session not found" }, 404);
  })
  .get("/:id", async (c) => {
    // MOCK: Uncomment to simulate slow session loading
    // await new Promise((r) => setTimeout(r, 5000))

    // MOCK: Uncomment to simulate session loading error
    // throw new HTTPException(
    //   500, 
    //   { message: "Mock error: session loading failed" }
    // )

    const id = c.req.param("id");
    const userId = c.get("userId");
    
    const session = await findOwnedSessionWithRecentMessages({
      sessionId: id,
      userId,
      limit: 101,
    });

    if (!session) {
      return c.json({ error: "Session not found" }, 404);
    }

    const { chatMessages: _chatMessages, ...sessionData } = session;
    const page = shapeMessagePage(session.chatMessages, 100);
    return c.json({
      ...sessionData,
      messages: page.messages,
      messagePage: {
        limit: 100,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
      },
    });
  })
  .delete("/:id", async (c) => {
    const id = c.req.param("id");
    const userId = c.get("userId");

    const result = await db.session.deleteMany({
      where: { id, userId },
    });

    if (result.count === 0) {
      return c.json({ error: "Session not found" }, 404);
    }

    return c.json({ success: true });
  })
  .post("/", requireCreditsBalance, createSessionValidator, async (c) => {
    // MOCK: Uncomment to simulate slow session loading
    // await new Promise((r) => setTimeout(r, 5000))

    // MOCK: Uncomment to simulate session loading error
    // throw new HTTPException(
    //   500, 
    //   { message: "Mock error: session loading failed" }
    // )

    const userId = c.get("userId");
    const data = c.req.valid("json");

    const session = await db.session.create({
      data: {
        ...data,
        userId,
      },
    });

    return c.json(session, 201);
  });

export default app;
