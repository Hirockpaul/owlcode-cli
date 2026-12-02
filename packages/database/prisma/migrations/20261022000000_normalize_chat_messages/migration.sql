-- Additive migration: retain Session.messages for rollback and old-version reads.
-- PostgreSQL supports every operation below inside a transaction (including the
-- non-concurrent indexes and foreign keys), so any validation failure rolls back
-- the schema changes and backfill together.
BEGIN;

ALTER TABLE "Session"
ADD COLUMN "nextMessageSequence" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "generationLeaseId" TEXT,
ADD COLUMN "generationLeaseExpiresAt" TIMESTAMP(3);

CREATE TABLE "ChatMessage" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "parts" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT,
    "model" TEXT,
    "mode" TEXT,
    "metadata" JSONB,
    "replyToId" TEXT,
    "replacesId" TEXT,
    "supersededAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatMessage_pkey" PRIMARY KEY ("id")
);

-- Reject malformed legacy values instead of silently coercing or omitting them.
DO $$
DECLARE
    invalid_session_id TEXT;
    invalid_sequence INTEGER;
BEGIN
    SELECT id INTO invalid_session_id
    FROM "Session"
    WHERE jsonb_typeof(messages) IS DISTINCT FROM 'array'
    ORDER BY id
    LIMIT 1;
    IF invalid_session_id IS NOT NULL THEN
        RAISE EXCEPTION 'Legacy messages must be a JSON array (session=%)', invalid_session_id;
    END IF;

    SELECT session.id, item.ordinality::INTEGER
    INTO invalid_session_id, invalid_sequence
    FROM "Session" AS session
    CROSS JOIN LATERAL jsonb_array_elements(session.messages) WITH ORDINALITY AS item(value, ordinality)
    WHERE jsonb_typeof(item.value) IS DISTINCT FROM 'object'
       OR lower(COALESCE(item.value->>'role', '')) NOT IN ('user', 'assistant', 'error')
       OR (item.value ? 'parts' AND jsonb_typeof(item.value->'parts') IS DISTINCT FROM 'array')
       OR (item.value ? 'metadata' AND jsonb_typeof(item.value->'metadata') IS DISTINCT FROM 'object')
    ORDER BY session.id, item.ordinality
    LIMIT 1;
    IF invalid_session_id IS NOT NULL THEN
        RAISE EXCEPTION 'Malformed legacy message (session=%, sequence=%)', invalid_session_id, invalid_sequence;
    END IF;
END $$;

-- Check the effective ID, including deterministic fallbacks, before inserting.
-- Conversation content is never included in the diagnostic.
DO $$
DECLARE
    duplicate_id TEXT;
    affected_sessions TEXT;
BEGIN
    SELECT effective_id, LEFT(string_agg(DISTINCT session_id, ',' ORDER BY session_id), 512)
    INTO duplicate_id, affected_sessions
    FROM (
        SELECT
            session.id AS session_id,
            COALESCE(NULLIF(item.value->>'id', ''), session.id || ':legacy:' || item.ordinality) AS effective_id
        FROM "Session" AS session
        CROSS JOIN LATERAL jsonb_array_elements(session.messages) WITH ORDINALITY AS item(value, ordinality)
    ) AS legacy
    GROUP BY effective_id
    HAVING COUNT(*) > 1
    ORDER BY effective_id
    LIMIT 1;

    IF duplicate_id IS NOT NULL THEN
        RAISE EXCEPTION 'Duplicate legacy message ID "%" (sessions=%)', duplicate_id, affected_sessions;
    END IF;
END $$;

-- Preserve legacy IDs when present. The session/ordinal fallback is deterministic,
-- so rerunning the backfill portion after a repaired failure produces the same IDs.
INSERT INTO "ChatMessage" (
    "id", "sessionId", "sequence", "role", "content", "parts",
    "status", "model", "mode", "metadata", "createdAt"
)
SELECT
    COALESCE(NULLIF(item.value->>'id', ''), session.id || ':legacy:' || item.ordinality),
    session.id,
    item.ordinality::INTEGER,
    CASE lower(COALESCE(item.value->>'role', 'error'))
      WHEN 'user' THEN 'user'
      WHEN 'assistant' THEN 'assistant'
      WHEN 'error' THEN 'error'
      ELSE 'error'
    END,
    COALESCE(item.value->>'content', ''),
    CASE WHEN jsonb_typeof(item.value->'parts') = 'array' THEN item.value->'parts' ELSE '[]'::jsonb END,
    item.value->>'status',
    item.value->>'model',
    item.value->>'mode',
    CASE WHEN jsonb_typeof(item.value->'metadata') = 'object' THEN item.value->'metadata' ELSE NULL END,
    session."createdAt" + (item.ordinality * interval '1 microsecond')
FROM "Session" AS session
CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(session.messages) = 'array' THEN session.messages ELSE '[]'::jsonb END
) WITH ORDINALITY AS item(value, ordinality)
;

UPDATE "Session" AS session
SET "nextMessageSequence" = counts.maximum
FROM (
    SELECT "sessionId", COALESCE(MAX(sequence), 0) AS maximum
    FROM "ChatMessage"
    GROUP BY "sessionId"
) AS counts
WHERE session.id = counts."sessionId";

CREATE UNIQUE INDEX "ChatMessage_sessionId_sequence_key" ON "ChatMessage"("sessionId", "sequence");
CREATE INDEX "ChatMessage_sessionId_supersededAt_sequence_idx" ON "ChatMessage"("sessionId", "supersededAt", "sequence");
CREATE INDEX "ChatMessage_replyToId_idx" ON "ChatMessage"("replyToId");
CREATE INDEX "ChatMessage_replacesId_idx" ON "ChatMessage"("replacesId");

ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_sessionId_fkey"
FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_replyToId_fkey"
FOREIGN KEY ("replyToId") REFERENCES "ChatMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_replacesId_fkey"
FOREIGN KEY ("replacesId") REFERENCES "ChatMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Compare every migrated row to its authoritative legacy array entry, per
-- session and sequence. This catches missing, extra, reordered, or altered rows.
DO $$
DECLARE
    mismatch_session_id TEXT;
    mismatch_sequence INTEGER;
BEGIN
    SELECT COALESCE(expected.session_id, actual."sessionId"), COALESCE(expected.sequence, actual.sequence)
    INTO mismatch_session_id, mismatch_sequence
    FROM (
        SELECT
            session.id AS session_id,
            item.ordinality::INTEGER AS sequence,
            COALESCE(NULLIF(item.value->>'id', ''), session.id || ':legacy:' || item.ordinality) AS id,
            lower(item.value->>'role') AS role,
            COALESCE(item.value->>'content', '') AS content,
            COALESCE(item.value->'parts', '[]'::jsonb) AS parts,
            item.value->>'status' AS status,
            item.value->>'model' AS model,
            item.value->>'mode' AS mode,
            item.value->'metadata' AS metadata,
            session."createdAt" + (item.ordinality * interval '1 microsecond') AS created_at
        FROM "Session" AS session
        CROSS JOIN LATERAL jsonb_array_elements(session.messages) WITH ORDINALITY AS item(value, ordinality)
    ) AS expected
    FULL OUTER JOIN "ChatMessage" AS actual
      ON actual."sessionId" = expected.session_id AND actual.sequence = expected.sequence
    WHERE actual.id IS DISTINCT FROM expected.id
       OR actual.role IS DISTINCT FROM expected.role
       OR actual.content IS DISTINCT FROM expected.content
       OR actual.parts IS DISTINCT FROM expected.parts
       OR actual.status IS DISTINCT FROM expected.status
       OR actual.model IS DISTINCT FROM expected.model
       OR actual.mode IS DISTINCT FROM expected.mode
       OR actual.metadata IS DISTINCT FROM expected.metadata
       OR actual."createdAt" IS DISTINCT FROM expected.created_at::TIMESTAMP(3)
       OR actual."sessionId" IS DISTINCT FROM expected.session_id
    ORDER BY expected.session_id NULLS LAST, expected.sequence NULLS LAST
    LIMIT 1;

    IF mismatch_session_id IS NOT NULL OR mismatch_sequence IS NOT NULL THEN
        RAISE EXCEPTION 'Legacy message validation failed (session=%, sequence=%)', mismatch_session_id, mismatch_sequence;
    END IF;

    SELECT session.id INTO mismatch_session_id
    FROM "Session" AS session
    LEFT JOIN "ChatMessage" AS message ON message."sessionId" = session.id
    GROUP BY session.id, session.messages, session."nextMessageSequence"
    HAVING COUNT(message.id) <> jsonb_array_length(session.messages)
       OR session."nextMessageSequence" <> COALESCE(MAX(message.sequence), 0)
    ORDER BY session.id
    LIMIT 1;
    IF mismatch_session_id IS NOT NULL THEN
        RAISE EXCEPTION 'Legacy per-session count or counter validation failed (session=%)', mismatch_session_id;
    END IF;
END $$;

COMMIT;
