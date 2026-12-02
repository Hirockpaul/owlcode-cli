#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
database_dir="$repo_dir/packages/database"
container="owlcode-migration-test-$RANDOM"
password="owlcode-test-only"

if ! docker info >/dev/null 2>&1; then
  echo "Docker is required and its daemon must be running for the disposable PostgreSQL migration test." >&2
  exit 1
fi

cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker run --rm -d --name "$container" \
  -e POSTGRES_PASSWORD="$password" \
  -p 127.0.0.1::5432 postgres:16-alpine >/dev/null

# The image starts a temporary init server (unix socket only) and then restarts.
# pg_isready can pass during init, so wait until the final server answers over TCP.
for _ in $(seq 1 60); do
  if docker exec "$container" psql -X -h 127.0.0.1 -U postgres -d postgres -c 'SELECT 1' >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$container" psql -X -h 127.0.0.1 -U postgres -d postgres -c 'SELECT 1' >/dev/null
port="$(docker port "$container" 5432/tcp | sed 's/.*://')"

psql_db() {
  local database="$1"
  docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$database"
}

prepare_baseline() {
  local database="$1"
  docker exec "$container" createdb -U postgres "$database"
  psql_db "$database" < "$database_dir/prisma/migrations/20261021000000_baseline/migration.sql" >/dev/null
  DATABASE_URL="postgresql://postgres:$password@127.0.0.1:$port/$database" \
    bun --bun run prisma migrate resolve --applied 20261021000000_baseline \
    --config "$database_dir/prisma.config.ts" >/dev/null
}

deploy() {
  local database="$1"
  DATABASE_URL="postgresql://postgres:$password@127.0.0.1:$port/$database" \
    bun --bun run prisma migrate deploy --config "$database_dir/prisma.config.ts"
}

prepare_baseline owlcode_valid
psql_db owlcode_valid >/dev/null <<'SQL'
INSERT INTO "Session" (id, "userId", title, "createdAt", "updatedAt", messages) VALUES
('empty', 'u1', 'Empty', now(), now(), '[]'),
('normal', 'u1', 'Normal', now(), now(), '[
  {"id":"m1","role":"user","content":"hello","parts":[{"type":"text","text":"hello"}],"status":"COMPLETE","model":"openai/gpt-oss-120b","mode":"BUILD"},
  {"id":"m2","role":"assistant","content":"done","parts":[{"type":"tool-readFile","toolCallId":"call-1","input":{"path":"a.ts"},"output":"ok"}],"status":"COMPLETE","model":"openai/gpt-oss-120b","mode":"BUILD"}
]');
SQL
deploy owlcode_valid >/dev/null
psql_db owlcode_valid >/dev/null <<'SQL'
DO $$
BEGIN
  IF (SELECT COUNT(*) FROM "ChatMessage") <> 2 THEN RAISE EXCEPTION 'valid backfill count mismatch'; END IF;
  IF EXISTS (
    SELECT 1 FROM "Session" s LEFT JOIN "ChatMessage" m ON m."sessionId"=s.id
    GROUP BY s.id, s.messages, s."nextMessageSequence"
    HAVING COUNT(m.id) <> jsonb_array_length(s.messages)
       OR s."nextMessageSequence" <> COALESCE(MAX(m.sequence), 0)
  ) THEN RAISE EXCEPTION 'per-session count/counter mismatch'; END IF;
  IF (SELECT parts->0->>'toolCallId' FROM "ChatMessage" WHERE id='m2') <> 'call-1' THEN
    RAISE EXCEPTION 'tool history mismatch';
  END IF;
END $$;
WITH bumped AS (
  UPDATE "Session" SET "nextMessageSequence"="nextMessageSequence"+1
  WHERE id='normal' RETURNING "nextMessageSequence"
)
INSERT INTO "ChatMessage" (id, "sessionId", sequence, role, content, parts)
SELECT 'm3', 'normal', "nextMessageSequence", 'user', 'next', '[]'::jsonb FROM bumped;
DO $$ BEGIN
  IF (SELECT sequence FROM "ChatMessage" WHERE id='m3') <> 3 THEN
    RAISE EXCEPTION 'post-migration sequence allocation mismatch';
  END IF;
END $$;
SQL

prepare_baseline owlcode_duplicate
psql_db owlcode_duplicate >/dev/null <<'SQL'
INSERT INTO "Session" (id, "userId", title, "createdAt", "updatedAt", messages) VALUES
('dup-a', 'u1', 'A', now(), now(), '[{"id":"duplicate","role":"user","content":"a","parts":[]}]'),
('dup-b', 'u1', 'B', now(), now(), '[{"id":"duplicate","role":"assistant","content":"b","parts":[]}]');
SQL
if deploy owlcode_duplicate >/tmp/owlcode-duplicate-migration.log 2>&1; then
  echo "duplicate-ID migration unexpectedly succeeded" >&2
  exit 1
fi
psql_db owlcode_duplicate >/dev/null <<'SQL'
DO $$ BEGIN
  IF to_regclass('public."ChatMessage"') IS NOT NULL THEN RAISE EXCEPTION 'duplicate failure left ChatMessage behind'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='Session' AND column_name='nextMessageSequence') THEN
    RAISE EXCEPTION 'duplicate failure left Session columns behind';
  END IF;
  IF EXISTS (
    SELECT 1 FROM _prisma_migrations
    WHERE migration_name='20261022000000_normalize_chat_messages' AND finished_at IS NOT NULL
  ) THEN RAISE EXCEPTION 'failed migration was marked successful'; END IF;
END $$;
SQL

prepare_baseline owlcode_malformed
psql_db owlcode_malformed >/dev/null <<'SQL'
INSERT INTO "Session" (id, "userId", title, "createdAt", "updatedAt", messages)
VALUES ('bad', 'u1', 'Bad', now(), now(), '[{"id":"bad-1","role":"system","content":"bad","parts":[]}]');
SQL
if deploy owlcode_malformed >/tmp/owlcode-malformed-migration.log 2>&1; then
  echo "malformed-data migration unexpectedly succeeded" >&2
  exit 1
fi
psql_db owlcode_malformed >/dev/null <<'SQL'
DO $$ BEGIN
  IF to_regclass('public."ChatMessage"') IS NOT NULL THEN RAISE EXCEPTION 'malformed failure left ChatMessage behind'; END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='Session' AND column_name='nextMessageSequence') THEN
    RAISE EXCEPTION 'malformed failure left Session columns behind';
  END IF;
END $$;
SQL

echo "message migration integration scenarios passed"
