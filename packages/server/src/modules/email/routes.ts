import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import type { AuthenticatedEnv } from "../../middleware/require-auth";
import { getEmailConfig, isEmailOwner } from "./config";
import { draftInputSchema, draftPatchSchema } from "./schemas";
import { DEFAULT_CHAT_MODEL_ID } from "@owlcode/shared";
import { isSupportedChatModel } from "../../lib/model";
import { requireCreditsBalance } from "../../middleware/require-credits-balance";
import { searchWeb } from "../../tools/web";
import { summarizeInbox } from "./summary";
import {
  EmailOperationError, approveDraft, createDraft, editDraft, getDraft,
  listDrafts, listHistory, listInbox, sendApprovedDraft, sendTestEmail,
} from "./service";

const idSchema = z.object({ id: z.string().min(1).max(128) });
const listSchema = z.object({ status: z.string().max(32).optional() });
const researchSchema = z.object({ query: z.string().trim().min(1).max(1_000), limit: z.number().int().min(1).max(10).default(5) }).strict();
const summarySchema = z.object({
  hours: z.number().int().min(1).max(168).default(24),
  model: z.string().refine(isSupportedChatModel, "Unsupported model").default(DEFAULT_CHAT_MODEL_ID),
}).strict();

function handleError(error: unknown, c: any) {
  if (error instanceof EmailOperationError) return c.json({ error: error.message }, error.status);
  if (error instanceof z.ZodError) return c.json({ error: "Invalid email request", issues: error.issues }, 400);
  throw error;
}

const app = new Hono<AuthenticatedEnv>()
  .use("*", async (c, next) => {
    if (!isEmailOwner(c.get("userId"))) return c.json({ error: "Zoye email is not available for this account" }, 403);
    await next();
  })
  .get("/status", (c) => {
    const config = getEmailConfig();
    return c.json({
      name: "Zoye", enabled: config.enabled, sendingEnabled: config.sendingEnabled,
      sender: config.from, mandatoryCc: config.alwaysCc,
      resendConfigured: Boolean(config.apiKey), inboundConfigured: Boolean(config.webhookSecret && config.ownerUserId),
      testRecipientConfigured: Boolean(config.testRecipient),
    });
  })
  .get("/drafts", zValidator("query", listSchema), async (c) => {
    try { return c.json({ drafts: await listDrafts(c.get("userId"), c.req.valid("query").status) }); }
    catch (error) { return handleError(error, c); }
  })
  .post("/drafts", zValidator("json", draftInputSchema), async (c) => {
    try { return c.json(await createDraft(c.get("userId"), c.req.valid("json")), 201); }
    catch (error) { return handleError(error, c); }
  })
  .get("/drafts/:id", zValidator("param", idSchema), async (c) => {
    try { return c.json(await getDraft(c.get("userId"), c.req.valid("param").id)); }
    catch (error) { return handleError(error, c); }
  })
  .patch("/drafts/:id", zValidator("param", idSchema), zValidator("json", draftPatchSchema), async (c) => {
    try { return c.json(await editDraft(c.get("userId"), c.req.valid("param").id, c.req.valid("json"))); }
    catch (error) { return handleError(error, c); }
  })
  .post("/drafts/:id/approve", zValidator("param", idSchema), async (c) => {
    try { return c.json(await approveDraft(c.get("userId"), c.req.valid("param").id)); }
    catch (error) { return handleError(error, c); }
  })
  .post("/drafts/:id/send", zValidator("param", idSchema), async (c) => {
    try { return c.json(await sendApprovedDraft(c.get("userId"), c.req.valid("param").id), 202); }
    catch (error) { return handleError(error, c); }
  })
  .post("/send-test", async (c) => {
    try { return c.json(await sendTestEmail(c.get("userId")), 202); }
    catch (error) { return handleError(error, c); }
  })
  .post("/research", zValidator("json", researchSchema), async (c) => {
    if (!getEmailConfig().enabled) return c.json({ error: "Zoye email features are disabled" }, 503);
    const result = await searchWeb(c.req.valid("json"), c.req.raw.signal);
    return c.json(result, result.success ? 200 : 503);
  })
  .post("/summarize", requireCreditsBalance, zValidator("json", summarySchema), async (c) => {
    const input = c.req.valid("json");
    try {
      return c.json(await summarizeInbox(c.get("userId"), input.hours, input.model));
    } catch (error) {
      if (error instanceof EmailOperationError) return handleError(error, c);
      return c.json({ error: "Unable to summarize inbound email" }, 502);
    }
  })
  .get("/history", async (c) => {
    try { return c.json({ executions: await listHistory(c.get("userId")) }); }
    catch (error) { return handleError(error, c); }
  })
  .get("/inbox", async (c) => {
    try { return c.json({ messages: await listInbox(c.get("userId")) }); }
    catch (error) { return handleError(error, c); }
  });

export default app;

