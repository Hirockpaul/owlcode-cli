import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import type { AuthenticatedEnv } from "../middleware/require-auth";
import {
  beginGithubConnection,
  listGithubConnections,
  revokeGithubConnection,
} from "../integrations/composio-github";

const revokeSchema = z.object({ connectedAccountId: z.string().min(1).max(128) }).strict();
export const connectSchema = z.object({}).strict();

const app = new Hono<AuthenticatedEnv>()
  .get("/github", async (c) => c.json({
    connections: await listGithubConnections(c.get("userId"), c.req.raw.signal),
  }))
  .post("/github/connect", async (c) => {
    const body = await c.req.text();
    if (body.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        return c.json({ error: "Invalid request body" }, 400);
      }
      if (!connectSchema.safeParse(parsed).success) {
        return c.json({ error: "Invalid request body" }, 400);
      }
    }
    return c.json(await beginGithubConnection(c.get("userId"), c.req.raw.signal), 201);
  })
  .post("/github/revoke", zValidator("json", revokeSchema), async (c) => {
    await revokeGithubConnection(
      c.get("userId"),
      c.req.valid("json").connectedAccountId,
      c.req.raw.signal,
    );
    return c.json({ revoked: true });
  });

export default app;
