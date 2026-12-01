import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readSessionMessages, shapeMessagePage } from "./conversation-store";

describe("conversation persistence compatibility", () => {
  test("reads legacy JSON sessions without modifying their history", () => {
    const legacy = [{ id: "u1", role: "user" as const, content: "hello" }];
    expect(readSessionMessages({ messages: legacy })).toEqual(legacy);
  });

  test("returns normalized active messages and preserves structured tool parts", () => {
    const toolPart = { type: "tool-readFile" as const, toolCallId: "call-1", output: "ok" };
    const messages = readSessionMessages({
      messages: [],
      chatMessages: [
        { id: "a-new", sequence: 3, role: "assistant", content: "new", parts: [toolPart], status: "COMPLETE", model: "m", mode: "BUILD", metadata: null, supersededAt: null },
        { id: "a-old", sequence: 2, role: "assistant", content: "old", parts: [], status: "COMPLETE", model: "m", mode: "BUILD", metadata: null, supersededAt: new Date() },
        { id: "u1", sequence: 1, role: "user", content: "read", parts: [], status: "COMPLETE", model: "m", mode: "BUILD", metadata: null, supersededAt: null },
      ],
    });
    expect(messages.map(({ id }) => id)).toEqual(["u1", "a-new"]);
    expect(messages[1]?.parts).toEqual([toolPart]);
  });

  test("migration is additive and enforces deterministic per-session ordering", () => {
    const sql = readFileSync(join(import.meta.dir, "../../../database/prisma/migrations/20261022000000_normalize_chat_messages/migration.sql"), "utf8");
    expect(sql).toContain('ADD COLUMN "nextMessageSequence"');
    expect(sql).toContain('jsonb_array_elements');
    expect(sql).toContain('"ChatMessage_sessionId_sequence_key"');
    expect(sql).not.toContain("ON CONFLICT DO NOTHING");
    expect(sql).toMatch(/^--[\s\S]*\bBEGIN;/);
    expect(sql.trimEnd()).toEndWith("COMMIT;");
    expect(sql).toContain("Duplicate legacy message ID");
    expect(sql).toContain("Legacy message validation failed");
    expect(sql).toContain('"generationLeaseId"');
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
  });

  test("sequence cursor pages are chronological without gaps or duplicates", () => {
    const row = (sequence: number) => ({
      id: `m${sequence}`,
      sequence,
      role: "user",
      content: String(sequence),
      parts: [],
      status: "COMPLETE",
      model: null,
      mode: null,
      metadata: null,
      supersededAt: null,
    });
    const first = shapeMessagePage([row(5), row(4), row(3), row(2)], 3);
    const second = shapeMessagePage([row(2), row(1)], 3);
    expect(first.messages.map(({ id }) => id)).toEqual(["m3", "m4", "m5"]);
    expect(first.nextCursor).toBe("3");
    expect(first.hasMore).toBe(true);
    expect(second.messages.map(({ id }) => id)).toEqual(["m1", "m2"]);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.messages, ...second.messages].map(({ id }) => id)).size).toBe(5);
  });
});
