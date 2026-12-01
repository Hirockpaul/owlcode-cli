# Normalized chat-message migration

## Baseline and confirmed limitations

`Session.messages` is currently a JSON array. Chat submission and completion read the
array and replace it with a modified copy. Concurrent writers can therefore overwrite
one another, ordering has no database constraint, and regeneration truncates stored
history. Tool calls/results survive only as message-part JSON.

| Area | Previous implementation | Confirmed limitation | Evidence |
|---|---|---|---|
| Ownership | `Session.userId` | Adequate; no user table is required for Clerk IDs | Prisma `Session` model |
| Messages | `Session.messages` JSON array | Whole-array read/replace permits lost updates | `routes/chat.ts` append paths |
| Ordering | JSON array position | No database-enforced logical order | No message table/index |
| Tools | Structured parts inside assistant JSON | Preserved, but not independently queryable | `messagePartSchema` |
| Regeneration | Truncate array after latest user | Deletes previous assistant/tool history | `/regenerate` route |
| Concurrency | Process-local generation guard | Multi-instance writes can race | `generation-limiter.ts` |
| Migrations | No prior migration directory | Live schema must be baselined/checked before deploy | `prisma/migrations` |

## Design

`ChatMessage` stores one conversation entry per row. `(sessionId, sequence)` is unique;
`Session.nextMessageSequence` is incremented atomically in the same transaction that
inserts a message. `parts` remains JSON to preserve the existing CLI/provider shape and
tool-call IDs without duplicating potentially large outputs. `replyToId` associates an
assistant/error response with its user request. `replacesId` and `supersededAt` retain
regenerated alternatives while letting the compatibility API select the active branch.

History reads use a bounded sequence cursor (`before=<sequence>`) and return messages
in chronological order with `hasMore`/`nextCursor` metadata. Chat generation reads the
latest 200 active records rather than every row in a long session. Client-generated
message UUIDs make accidental request replays detectable without duplicate inserts.

`Session.generationLeaseId` and `generationLeaseExpiresAt` enforce the existing
one-active-generation rule across server replicas. Acquisition is an atomic conditional
update; cleanup verifies the lease ID, and expiration recovers abandoned leases.

The legacy `Session.messages` column is intentionally retained. The first migration is
additive and backfills rows in JSON array order. No new database or service is needed.

## Preconditions and validation

Before production deployment, run read-only checks for duplicate non-empty legacy IDs,
non-array `messages`, and the number of array elements. After migration, verify that:

```sql
SELECT value->>'id', COUNT(*)
FROM "Session", LATERAL jsonb_array_elements(messages) value
WHERE jsonb_typeof(messages) = 'array' AND NULLIF(value->>'id', '') IS NOT NULL
GROUP BY 1 HAVING COUNT(*) > 1;
SELECT COUNT(*) FROM "ChatMessage";
SELECT SUM(jsonb_array_length(messages)) FROM "Session" WHERE jsonb_typeof(messages) = 'array';
SELECT "sessionId", sequence, COUNT(*) FROM "ChatMessage" GROUP BY 1,2 HAVING COUNT(*) > 1;
SELECT COUNT(*) FROM "ChatMessage" m LEFT JOIN "Session" s ON s.id=m."sessionId" WHERE s.id IS NULL;
```

The `ChatMessage` count must equal the JSON-element sum; duplicate-ID,
duplicate-sequence, and orphan checks must return zero rows/count.
Missing IDs receive deterministic session/ordinal fallback IDs, and missing content or
parts use the existing empty-value compatibility policy. Structurally malformed entries
and unsupported roles fail validation rather than being silently omitted or coerced.

The migration itself enforces these checks before backfill. Non-array session history,
non-object entries, unsupported roles, malformed `parts`/`metadata`, and duplicate
effective message IDs abort the migration with session/sequence or ID/session diagnostics
but no conversation content. The complete additive migration is wrapped in an explicit
PostgreSQL transaction and validates every migrated field plus per-session counts and
counters before commit. Correct the legacy data and rerun; no partial schema or backfill
from the failed attempt remains.

Because the repository previously had no migration history, production deployment also
requires checking `_prisma_migrations` and baselining the already-existing `Session`
schema if necessary. Do not run the new migration until that state is understood.

## Deployment and recovery

Review with `bun --bun run prisma validate` and `bun --bun run prisma migrate diff`
from `packages/database`. Generate the client locally with `bun run db:generate`.
After backup and precondition checks, production would use `prisma migrate deploy`—not
`db push` and never `migrate reset`. This repository task does not run that command.

Rollback is application-first: redeploy the old application, which can still read the
untouched JSON column. Prefer forward repair of the additive table. Dropping it would
discard messages written after cutover, so destructive rollback requires a reverse
export into the legacy JSON column and a verified backup.
