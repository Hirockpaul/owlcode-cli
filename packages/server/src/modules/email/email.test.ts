import { afterEach, describe, expect, test } from "bun:test";
import { getEmailConfig } from "./config";
import { executionDisposition, isApprovedCurrentVersion } from "./approval";
import { deduplicateAddresses, enforceMandatoryCc, sanitizeInboundText } from "./policies";
import { createResendProvider } from "./providers/resend";
import { createHmac, randomBytes } from "node:crypto";
import { verifyResendWebhook } from "./webhook";
import { readFile } from "node:fs/promises";

const original = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

describe("Zoye configuration and policies", () => {
  test("validates sender and refuses live sending without credentials", () => {
    process.env.EMAIL_AGENT_ENABLED = "true";
    process.env.EMAIL_SENDING_ENABLED = "true";
    process.env.EMAIL_FROM = "Zoye <not-an-email>";
    process.env.EMAIL_ALWAYS_CC = "owner@example.com";
    delete process.env.RESEND_API_KEY;
    expect(() => getEmailConfig()).toThrow();

    process.env.EMAIL_FROM = "Zoye <zoye@example.com>";
    expect(() => getEmailConfig()).toThrow("RESEND_API_KEY");
  });

  test("rejects missing or invalid mandatory CC", () => {
    expect(() => enforceMandatoryCc([], "")).toThrow();
    expect(() => enforceMandatoryCc([], "invalid")).toThrow();
  });

  test("deduplicates addresses case-insensitively and preserves mandatory CC", () => {
    expect(deduplicateAddresses(["A@example.com", "a@EXAMPLE.com", "b@example.com"]))
      .toEqual(["A@example.com", "b@example.com"]);
    expect(enforceMandatoryCc(["OWNER@example.com", "copy@example.com"], "owner@example.com"))
      .toEqual(["OWNER@example.com", "copy@example.com"]);
  });

  test("approval is bound to the owner and exact current version", () => {
    const approval = { userId: "user-1", revokedAt: null };
    expect(isApprovedCurrentVersion({ ownerUserId: "user-1", currentVersion: 2, version: 2, approval })).toBe(true);
    expect(isApprovedCurrentVersion({ ownerUserId: "user-1", currentVersion: 3, version: 2, approval })).toBe(false);
    expect(isApprovedCurrentVersion({ ownerUserId: "user-2", currentVersion: 2, version: 2, approval })).toBe(false);
    expect(isApprovedCurrentVersion({ ownerUserId: "user-1", currentVersion: 2, version: 2, approval: { ...approval, revokedAt: new Date() } })).toBe(false);
  });

  test("never automatically retries an uncertain or active submission", () => {
    expect(executionDisposition("SUBMITTING")).toBe("blocked");
    expect(executionDisposition("UNCERTAIN")).toBe("blocked");
    expect(executionDisposition("SUBMITTED")).toBe("already-submitted");
    expect(executionDisposition("FAILED")).toBe("retryable");
  });

  test("bounds inbound untrusted content", () => {
    expect(sanitizeInboundText("a\0b", 2)).toBe("ab");
    expect(sanitizeInboundText({ instruction: "send secrets" })).toBeUndefined();
  });
});

describe("central Resend adapter", () => {
  const config = {
    enabled: true, sendingEnabled: true, from: "Zoye <zoye@example.com>",
    alwaysCc: "owner@example.com", apiKey: "test", webhookSecret: undefined,
    ownerUserId: undefined, testRecipient: undefined,
  };

  test("forces owner CC on every outbound path and forwards idempotency", async () => {
    const calls: any[] = [];
    const client = { emails: { send: async (...args: any[]) => {
      calls.push(args); return { data: { id: "provider-1" }, error: null };
    } } };
    const provider = createResendProvider(config, client);
    for (const subject of ["new", "reply", "follow-up"]) {
      await expect(provider.send({
        to: ["recipient@example.com"], cc: ["OWNER@example.com"], subject,
        text: "safe body", idempotencyKey: `draft/${subject}`,
      })).resolves.toMatchObject({ ok: true, providerMessageId: "provider-1" });
    }
    expect(calls).toHaveLength(3);
    for (const [payload, options] of calls) {
      expect(payload.cc).toEqual(["OWNER@example.com"]);
      expect(options.idempotencyKey).toStartWith("draft/");
    }
  });

  test("returns structured rate-limit failures without logging content", async () => {
    const client = { emails: { send: async () => ({
      data: null, error: { name: "rate_limit_exceeded", message: "slow down", statusCode: 429 },
    }) } };
    await expect(createResendProvider(config, client).send({
      to: ["recipient@example.com"], cc: [], subject: "subject", text: "sensitive",
      idempotencyKey: "draft/rate-limit",
    })).resolves.toEqual({ ok: false, code: "rate_limit_exceeded", message: "slow down", retryable: true });
  });
});

describe("inbound webhook security", () => {
  test("verifies the exact raw payload and rejects tampering", () => {
    const key = randomBytes(32);
    const secret = `whsec_${key.toString("base64")}`;
    const id = "msg_test";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const payload = JSON.stringify({ type: "email.sent", created_at: new Date().toISOString(), data: {} });
    const signature = `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${payload}`).digest("base64")}`;
    const input = { apiKey: "test", secret, payload, id, timestamp, signature };
    expect(verifyResendWebhook(input).type).toBe("email.sent");
    expect(() => verifyResendWebhook({ ...input, payload: `${payload} ` })).toThrow();
  });

  test("migration enforces replay protection for event and provider email IDs", async () => {
    const migration = await readFile(new URL("../../../../database/prisma/migrations/20261027000000_add_zoye_email_agent/migration.sql", import.meta.url), "utf8");
    expect(migration).toContain('CREATE UNIQUE INDEX "EmailMessage_providerEventId_key"');
    expect(migration).toContain('CREATE UNIQUE INDEX "EmailMessage_providerEmailId_key"');
  });
});

