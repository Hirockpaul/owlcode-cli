import { z } from "zod";

const address = z.string().trim().email().max(320);

function booleanEnv(name: string, fallback = false) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be either true or false`);
}

function configured(name: string, fallback: string) {
  return process.env[name] === undefined ? fallback : process.env[name]!;
}

function senderAddress(value: string) {
  const match = value.match(/^(?:[^<>\r\n]+\s*)?<([^<>\r\n]+)>$/);
  return address.parse(match?.[1] ?? value);
}

export type EmailConfig = ReturnType<typeof getEmailConfig>;

export function getEmailConfig() {
  const enabled = booleanEnv("EMAIL_AGENT_ENABLED");
  const sendingEnabled = booleanEnv("EMAIL_SENDING_ENABLED");
  const from = configured("EMAIL_FROM", "Zoye <zoye@themidst.xyz>").trim();
  const alwaysCc = configured("EMAIL_ALWAYS_CC", "").trim();
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const webhookSecret = process.env.EMAIL_WEBHOOK_SECRET?.trim();
  const ownerUserId = process.env.EMAIL_OWNER_USER_ID?.trim();
  const testRecipient = process.env.EMAIL_TEST_RECIPIENT?.trim();

  if (enabled || sendingEnabled) {
    if (!from) throw new Error("EMAIL_FROM is required when the email agent is enabled");
    senderAddress(from);
    address.parse(alwaysCc);
  }
  if (sendingEnabled) {
    if (!enabled) throw new Error("EMAIL_AGENT_ENABLED must be true before email sending can be enabled");
    if (!apiKey) throw new Error("RESEND_API_KEY is required when email sending is enabled");
  }
  if (webhookSecret && !ownerUserId) {
    throw new Error("EMAIL_OWNER_USER_ID is required when EMAIL_WEBHOOK_SECRET is configured");
  }
  if (testRecipient) address.parse(testRecipient);

  return { enabled, sendingEnabled, from, alwaysCc, apiKey, webhookSecret, ownerUserId, testRecipient };
}

/**
 * Zoye is owner-only: access requires EMAIL_OWNER_USER_ID to be configured and to
 * match the authenticated user. Fails closed when the variable is unset.
 */
export function isEmailOwner(userId: string | undefined, ownerUserId = process.env.EMAIL_OWNER_USER_ID?.trim()) {
  return Boolean(userId && ownerUserId && userId === ownerUserId);
}

export function validateEmailConfiguration() {
  getEmailConfig();
}

