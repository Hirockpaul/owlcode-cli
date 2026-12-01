import { describe, expect, test } from "bun:test";
import { appendTextPart, applyStreamEvent, parseSseEvents, type Message } from "./chat-stream";

const assistant = (parts: Message["parts"] = []): Message => ({ id: "a1", role: "assistant", parts });

describe("appendTextPart", () => {
  test("starts a new part when the list is empty", () => {
    expect(appendTextPart([], "text", "Hi")).toEqual([{ type: "text", text: "Hi" }]);
  });

  test("merges into the last part of the same type", () => {
    const parts = appendTextPart([{ type: "text", text: "Hel" }], "text", "lo");
    expect(parts).toEqual([{ type: "text", text: "Hello" }]);
  });

  test("starts a new part when the type changes", () => {
    const parts = appendTextPart([{ type: "reasoning", text: "thinking" }], "text", "answer");
    expect(parts).toEqual([
      { type: "reasoning", text: "thinking" },
      { type: "text", text: "answer" },
    ]);
  });

  test("does not mutate the input", () => {
    const original = [{ type: "text" as const, text: "a" }];
    appendTextPart(original, "text", "b");
    expect(original).toEqual([{ type: "text", text: "a" }]);
  });
});

describe("parseSseEvents", () => {
  test("parses multiple events", () => {
    const chunk = 'data: {"type":"text-delta","text":"a"}\n\ndata: {"type":"text-delta","text":"b"}';
    expect(parseSseEvents(chunk)).toEqual([
      { type: "text-delta", text: "a" },
      { type: "text-delta", text: "b" },
    ]);
  });

  test("ignores blocks without data lines such as comments", () => {
    expect(parseSseEvents(': keep-alive\n\ndata: {"type":"done","messageId":"m","durationMs":5}')).toEqual([
      { type: "done", messageId: "m", durationMs: 5 },
    ]);
  });

  test("joins multi-line data fields", () => {
    expect(parseSseEvents('data: {"type":"text-delta",\ndata: "text":"x"}')).toEqual([
      { type: "text-delta", text: "x" },
    ]);
  });

  test("returns an empty list for empty input", () => {
    expect(parseSseEvents("")).toEqual([]);
  });

  test("throws on malformed JSON", () => {
    expect(() => parseSseEvents("data: {nope")).toThrow();
  });
});

describe("applyStreamEvent", () => {
  test("appends text deltas", () => {
    let message = assistant();
    message = applyStreamEvent(message, { type: "text-delta", text: "Hel" });
    message = applyStreamEvent(message, { type: "text-delta", text: "lo" });
    expect(message.parts).toEqual([{ type: "text", text: "Hello" }]);
  });

  test("keeps reasoning and text as separate parts", () => {
    let message = assistant();
    message = applyStreamEvent(message, { type: "reasoning-data", text: "hmm" });
    message = applyStreamEvent(message, { type: "text-delta", text: "ok" });
    expect(message.parts.map((part) => part.type)).toEqual(["reasoning", "text"]);
  });

  test("a tool call adds an input-available tool part", () => {
    const message = applyStreamEvent(assistant(), {
      type: "tool-call",
      toolCallId: "t1",
      toolName: "readFile",
      args: { path: "a.ts" },
      execution: "local",
      runId: "r1",
    } as never);
    expect(message.parts).toEqual([
      { type: "tool-readFile", toolCallId: "t1", input: { path: "a.ts" }, state: "input-available" },
    ]);
  });

  test("a tool result completes only the matching tool part", () => {
    const start = assistant([
      { type: "tool-readFile", toolCallId: "t1", state: "input-available" },
      { type: "tool-grep", toolCallId: "t2", state: "input-available" },
    ]);
    const message = applyStreamEvent(start, { type: "tool-result", toolCallId: "t2", result: "found" });
    expect(message.parts).toEqual([
      { type: "tool-readFile", toolCallId: "t1", state: "input-available" },
      { type: "tool-grep", toolCallId: "t2", state: "output-available", output: "found" },
    ]);
  });

  test("done swaps in the server message id and records the duration", () => {
    const start: Message = { ...assistant(), metadata: { mode: "BUILD" as never } };
    const message = applyStreamEvent(start, { type: "done", messageId: "server-1", durationMs: 1200 });
    expect(message.id).toBe("server-1");
    expect(message.metadata).toEqual({ mode: "BUILD", durationMs: 1200 });
  });

  test("error events leave the message unchanged", () => {
    const start = assistant([{ type: "text", text: "partial" }]);
    expect(applyStreamEvent(start, { type: "error", message: "boom" })).toBe(start);
  });

  test("does not mutate the input message", () => {
    const start = assistant();
    applyStreamEvent(start, { type: "text-delta", text: "x" });
    expect(start.parts).toEqual([]);
  });
});
