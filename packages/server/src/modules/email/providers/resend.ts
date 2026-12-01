import { Resend } from "resend";
import type { EmailConfig } from "../config";
import { deduplicateAddresses, enforceMandatoryCc, recipientListSchema } from "../policies";

export type OutboundEmail = {
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  html?: string;
  replyToMessageId?: string;
  idempotencyKey: string;
};

export type SendResult =
  | { ok: true; providerMessageId: string; cc: string[] }
  | { ok: false; code: string; message: string; retryable: boolean };

export interface EmailProvider {
  send(message: OutboundEmail): Promise<SendResult>;
}

type ResendSender = {
  emails: {
    send(
      payload: { from: string; to: string[]; cc: string[]; subject: string; text: string; html?: string; headers?: Record<string, string> },
      options: { idempotencyKey: string; signal: AbortSignal },
    ): Promise<
      | { data: { id: string }; error: null }
      | { data: null; error: { name: string; message: string; statusCode: number | null } }
    >;
  };
};

export function createResendProvider(config: EmailConfig, client: ResendSender = new Resend(config.apiKey) as ResendSender): EmailProvider {
  return {
    async send(message) {
      if (!config.sendingEnabled || !config.apiKey) {
        return { ok: false, code: "SENDING_DISABLED", message: "Email sending is disabled", retryable: false };
      }
      const to = deduplicateAddresses(recipientListSchema.parse(message.to));
      const cc = enforceMandatoryCc(message.cc, config.alwaysCc);
      const response = await client.emails.send({
        from: config.from,
        to,
        cc,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(message.replyToMessageId ? { headers: {
          "In-Reply-To": message.replyToMessageId,
          "References": message.replyToMessageId,
        } } : {}),
      }, {
        idempotencyKey: message.idempotencyKey,
        signal: AbortSignal.timeout(30_000),
      });
      if (response.error) {
        return {
          ok: false,
          code: response.error.name,
          message: response.error.message,
          retryable: response.error.statusCode === 429 || (response.error.statusCode ?? 0) >= 500,
        };
      }
      return { ok: true, providerMessageId: response.data.id, cc };
    },
  };
}

