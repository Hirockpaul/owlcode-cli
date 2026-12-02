import { describe, expect, test } from "bun:test";
import { streamText, wrapLanguageModel } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { nvidiaReasoningMiddleware } from "./model";

function streamOf(chunks: unknown[]) {
  const model = new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "stream-start", warnings: [] },
          ...chunks,
          { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } } },
        ],
      }) as never,
    }),
  });
  return streamText({ model: wrapLanguageModel({ model, middleware: nvidiaReasoningMiddleware }), prompt: "hi" });
}

async function collect(result: ReturnType<typeof streamText>) {
  let reasoning = "";
  let text = "";
  for await (const part of result.fullStream) {
    if (part.type === "reasoning-delta") reasoning += part.text;
    if (part.type === "text-delta") text += part.text;
  }
  return { reasoning, text };
}

describe("Nemotron reasoning handling", () => {
  test("keeps the answer as text when reasoning arrives in its own field and content has no </think>", async () => {
    const { reasoning, text } = await collect(streamOf([
      { type: "reasoning-start", id: "r1" },
      { type: "reasoning-delta", id: "r1", delta: "The user said hi." },
      { type: "reasoning-end", id: "r1" },
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "Hello! How can I help you today?" },
      { type: "text-end", id: "t1" },
    ]));
    expect(reasoning).toBe("The user said hi.");
    expect(text).toBe("Hello! How can I help you today?");
  });

  test("still splits inline <think>…</think> blocks out of the answer", async () => {
    const { reasoning, text } = await collect(streamOf([
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "<think>planning</think>Final answer" },
      { type: "text-end", id: "t1" },
    ]));
    expect(reasoning).toBe("planning");
    expect(text.trim()).toBe("Final answer");
  });

  test("a plain answer with no reasoning stays an answer", async () => {
    const { reasoning, text } = await collect(streamOf([
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "Hi there" },
      { type: "text-end", id: "t1" },
    ]));
    expect(reasoning).toBe("");
    expect(text).toBe("Hi there");
  });
});
