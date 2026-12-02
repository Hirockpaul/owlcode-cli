# Zoye email agent

Zoye is OwlCode's authenticated email capability. Drafts are user-owned and versioned. Approval is bound to an exact version; editing creates a new version and revokes the previous approval. Every provider submission is centrally forced to include `EMAIL_ALWAYS_CC`, including test messages and future reply/follow-up paths.

**Owner-only.** Zoye is available only to the account whose Clerk user ID equals `EMAIL_OWNER_USER_ID`. For every other user the `/email/*` routes return 403, the `zoye_*` tools are not offered to the model, and the `/email*` slash commands do nothing. If `EMAIL_OWNER_USER_ID` is unset, nobody has access.

The default sign-off is `Best regards,` followed by `Zoye`. Messages should disclose that they are automated where appropriate, but the signature does not use the phrase “AI Assistant for Hirock.”

## Setup

1. Verify the sending domain in Resend. `EMAIL_FROM` alone does not create an inbox and OwlCode never changes DNS.
2. Configure the variables documented in `packages/server/.env.example`.
3. Apply the Prisma migration and regenerate the client.
4. Set `EMAIL_AGENT_ENABLED=true` to allow drafting. Leave `EMAIL_SENDING_ENABLED=false` until the domain, tests, and production configuration have been verified.
5. Set `EMAIL_SENDING_ENABLED=true` only when live sending is intended.

`EMAIL_TEST_RECIPIENT` is a server-side allowlist for the manually invoked `owlcode email send-test` command. The caller cannot override it. The command creates and approves an exact test draft as the authenticated caller before submission, and mandatory CC still applies.

## Commands

```text
owlcode email status
owlcode email draft --to person@example.com --subject "Hello" --body "Message"
owlcode email drafts
owlcode email approve <draft-id>
owlcode email send <draft-id>
owlcode email send-test
owlcode email inbox
owlcode email summarize --today
owlcode email research "backend developer opportunities"
owlcode email history
```

For replies, pass `--reply-to-message-id` when creating the draft. Zoye submits RFC `In-Reply-To` and `References` headers from the approved version. In conversation, Zoye can read recent plain-text inbound messages for summaries and reply drafts; those bodies remain explicitly marked as untrusted model input.

An API success means Resend accepted the submission; it is not confirmation of delivery. A timeout or unknown network outcome is recorded as `UNCERTAIN` and is not automatically retried. Inspect Resend before taking further action. Explicit provider failures can be retried using the same idempotency key.

## Inbound prerequisites

Inbound processing is optional and separate from sending. Configure a Resend-provided receiving address or a receiving domain and its required MX records, then register the public `/webhooks/resend` endpoint for `email.received`. Set `EMAIL_WEBHOOK_SECRET` to its signing secret and `EMAIL_OWNER_USER_ID` to the owning Clerk user ID. Resend signatures are verified against the raw request body before parsing. Event IDs are unique in the database, making replayed deliveries idempotent.

Inbound bodies are stored as untrusted content, never logged or rendered by this module, and can never authorize an approval, send, tool call, or policy change. Only attachment metadata is retained; attachment bytes and remote URLs are not fetched.

