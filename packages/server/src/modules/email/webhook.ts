import { Hono } from "hono";
import { Resend } from "resend";
import { db } from "@owlcode/database/client";
import { getEmailConfig } from "./config";
import { sanitizeInboundText } from "./policies";

export function verifyResendWebhook(input: {
  apiKey: string;
  secret: string;
  payload: string;
  id: string;
  timestamp: string;
  signature: string;
}) {
  return new Resend(input.apiKey).webhooks.verify({
    payload: input.payload,
    headers: { id: input.id, timestamp: input.timestamp, signature: input.signature },
    webhookSecret: input.secret,
  });
}

const app = new Hono().post("/", async (c) => {
  const config = getEmailConfig();
  if (!config.enabled || !config.webhookSecret || !config.ownerUserId || !config.apiKey) {
    return c.json({ error: "Inbound email processing is not configured" }, 503);
  }
  const id = c.req.header("svix-id");
  const timestamp = c.req.header("svix-timestamp");
  const signature = c.req.header("svix-signature");
  if (!id || !timestamp || !signature) return c.json({ error: "Invalid webhook signature" }, 400);
  const payload = await c.req.text();
  let event;
  try {
    event = verifyResendWebhook({ apiKey: config.apiKey, secret: config.webhookSecret, payload, id, timestamp, signature });
  } catch {
    return c.json({ error: "Invalid webhook signature" }, 400);
  }
  if (event.type !== "email.received") return c.json({ received: true });

  const existing = await db.emailMessage.findFirst({
    where: { OR: [{ providerEventId: id }, { providerEmailId: event.data.email_id }] }, select: { id: true },
  });
  if (existing) return c.json({ received: true, duplicate: true });

  const resend = new Resend(config.apiKey);
  const received = await resend.emails.receiving.get(event.data.email_id, { html_format: "cid" }, { signal: AbortSignal.timeout(30_000) });
  // Fail before storing anything so Resend retries instead of the retry being treated as a duplicate.
  if (received.error) return c.json({ error: "Failed to fetch received email" }, 502);
  const detail = received.data;
  try {
    await db.emailMessage.create({
      data: {
        userId: config.ownerUserId, providerEmailId: event.data.email_id, providerEventId: id,
        sender: event.data.from, to: event.data.to, cc: event.data.cc, subject: event.data.subject,
        bodyText: sanitizeInboundText(detail?.text), bodyHtml: sanitizeInboundText(detail?.html, 250_000),
        messageId: event.data.message_id,
        attachmentMetadata: event.data.attachments.map((item) => ({
          id: item.id, filename: item.filename, contentType: item.content_type,
          disposition: item.content_disposition, contentId: item.content_id,
        })),
        status: detail ? "RECEIVED_UNTRUSTED" : "METADATA_ONLY",
        receivedAt: new Date(event.data.created_at),
      },
    });
  } catch (error) {
    const duplicate = await db.emailMessage.findFirst({
      where: { OR: [{ providerEventId: id }, { providerEmailId: event.data.email_id }] }, select: { id: true },
    });
    if (duplicate) return c.json({ received: true, duplicate: true });
    throw error;
  }
  return c.json({ received: true }, 201);
});

export default app;

