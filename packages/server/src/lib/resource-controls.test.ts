import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { MAX_PROMPT_CHARACTERS, clientToolResultSchema, getToolContracts, Mode } from "@owlcode/shared";
import { submitSchema } from "../routes/chat";
import { canRetryContextOverflow } from "../services/chat/chat-orchestrator";
import { buildConversationHistory } from "../services/chat/conversation-context";
import { assertModelRequestFits, budgetConversation, estimateTokens, MODEL_BUDGETS } from "./context-budget";
import { createGenerationLimiter, GenerationLimitError } from "./generation-limiter";
import { RESOURCE_LIMITS } from "./resource-limits";
import { serializeToolResult } from "./tool-result";
import { createRateLimit } from "../middleware/rate-limit";
import { createClientToolRun, submitClientToolResult } from "./client-tool-bridge";
import { classifyProviderError } from "./error-message";
import { createTools, isClientTool } from "../tools";

describe("request limits", () => {
  test("rejects prompts longer than 50,000 characters", () => {
    const base = { mode: Mode.BUILD, model: "openai/gpt-oss-120b" };
    expect(submitSchema.safeParse({ ...base, content: "x".repeat(MAX_PROMPT_CHARACTERS) }).success).toBe(true);
    expect(submitSchema.safeParse({ ...base, content: "x".repeat(MAX_PROMPT_CHARACTERS + 1) }).success).toBe(false);
  });

  test("accepts stable client message IDs and rejects malformed IDs", () => {
    const base = { content: "hello", mode: Mode.BUILD, model: "openai/gpt-oss-120b" };
    expect(submitSchema.safeParse({ ...base, messageId: "21df4a1c-c36d-4f42-b447-0c9990a3ce8c" }).success).toBe(true);
    expect(submitSchema.safeParse({ ...base, messageId: "not-a-uuid" }).success).toBe(false);
  });

  test("rejects request bodies over the configured byte limit", async () => {
    const app = new Hono().use("*", bodyLimit({
      maxSize: 10,
      onError: (c) => c.json({ error: "too large" }, 413),
    })).post("/", async (c) => c.text(await c.req.text()));
    const response = await app.request("/", { method: "POST", body: "12345678901" });
    expect(response.status).toBe(413);
  });

  test("enforces deterministic per-key rate limits", async () => {
    let now = 1_000;
    const app = new Hono().use("*", createRateLimit({ limit: 2, key: () => "user-1", now: () => now })).get("/", (c) => c.text("ok"));
    expect((await app.request("/")).status).toBe(200);
    expect((await app.request("/")).status).toBe(200);
    expect((await app.request("/")).status).toBe(429);
    now += 60_000;
    expect((await app.request("/")).status).toBe(200);
  });
});

describe("context budgets", () => {
  test("uses byte and lexical structure for conservative fallback estimates", () => {
    expect(estimateTokens("a b c d")).toBeGreaterThanOrEqual(8);
    expect(estimateTokens("😀".repeat(100))).toBeGreaterThan(100);
  });

  test("defines distinct verified conservative model ceilings", () => {
    expect(MODEL_BUDGETS["openai/gpt-oss-120b"].contextWindow).toBe(131_072);
    expect(MODEL_BUDGETS["gemini-2.5-flash"].contextWindow).toBe(1_048_576);
    expect(MODEL_BUDGETS["nvidia/nemotron-3-ultra-550b-a55b"].contextWindow).toBe(262_144);
  });

  test("compacts old history while preserving system instructions and current request", () => {
    const current = "CURRENT REQUIREMENT: do not change permissions";
    const result = budgetConversation({
      modelId: "openai/gpt-oss-120b",
      system: "CRITICAL SYSTEM INSTRUCTIONS",
      mode: Mode.BUILD,
      messages: [
        { role: "user", content: "old request ".repeat(40_000) },
        { role: "assistant", content: "old response ".repeat(40_000) },
        { role: "user", content: current },
      ],
    });
    expect(result.compacted).toBe(true);
    expect(result.messages.at(-1)).toEqual({ role: "user", content: current });
    expect(result.messages.some((message) => message.content.includes("old request"))).toBe(true);
    expect(result.estimatedInputTokens + result.reservedOutputTokens + result.safetyMarginTokens)
      .toBeLessThanOrEqual(result.effectiveContextWindow);
  });

  test("rejects a current request that cannot fit", () => {
    expect(() => budgetConversation({
      modelId: "openai/gpt-oss-120b",
      system: "system",
      mode: Mode.BUILD,
      messages: [{ role: "user", content: "x".repeat(400_000) }],
    })).toThrow("current request");
  });

  test("checks the budget again for every agent step", () => {
    expect(() => assertModelRequestFits({
      system: "system",
      messages: [{ role: "tool", content: "x".repeat(400_000) }],
      mode: Mode.BUILD,
      contextWindow: 131_072,
      reservedOutputTokens: 8_192,
      safetyMarginTokens: 4_096,
    })).toThrow("Model step");
  });
});

describe("tool and generation controls", () => {
  test("persisted tool interactions reconstruct provider-native call/result messages", () => {
    const history = buildConversationHistory([{
      id: "a1",
      role: "assistant",
      content: "I inspected the file.",
      parts: [{
        type: "tool-readFile",
        toolCallId: "call-1",
        input: { path: "src/app.ts" },
        output: "export const value = 1;",
      }],
    }]);
    const providerMessages = history[0]?.providerMessages ?? [];
    expect(providerMessages.map(({ role }) => role)).toEqual(["assistant", "tool"]);
    expect(providerMessages[0]?.content).toContainEqual(expect.objectContaining({
      type: "tool-call",
      toolCallId: "call-1",
      toolName: "readFile",
      input: { path: "src/app.ts" },
    }));
    expect(providerMessages[1]?.content).toContainEqual(expect.objectContaining({
      type: "tool-result",
      toolCallId: "call-1",
      toolName: "readFile",
      output: { type: "json", value: "export const value = 1;" },
    }));
  });

  test("rejects transport-oversized and unserializable client results", () => {
    expect(clientToolResultSchema.safeParse({ runId: "r", toolCallId: "t", result: "x".repeat(1_048_577) }).success).toBe(false);
    expect(() => serializeToolResult(undefined)).toThrow("JSON-serializable");
  });

  test("truncates model-context tool output with explicit metadata", () => {
    const result = serializeToolResult("x".repeat(200), { maxBytes: 1_000, maxContextCharacters: 100 });
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(100);
    expect(result.text).toContain("truncated");
  });

  test("limits users and sessions and releases idempotently", () => {
    const limiter = createGenerationLimiter({ perUser: 2, perSession: 1 });
    const releaseA = limiter.acquire("u", "a");
    expect(() => limiter.acquire("u", "a")).toThrow(GenerationLimitError);
    const releaseB = limiter.acquire("u", "b");
    expect(() => limiter.acquire("u", "c")).toThrow(GenerationLimitError);
    releaseA(); releaseA();
    expect(() => limiter.acquire("u", "c")).not.toThrow();
    releaseB();
  });

  test("cleans up client-tool waits after timeout and close", async () => {
    const run = createClientToolRun("u", "s", { timeoutMs: 5 });
    await expect(run.waitForResult("one")).resolves.toMatchObject({ error: expect.any(String) });
    const pending = run.waitForResult("two");
    run.close();
    await expect(pending).rejects.toThrow("ended");
    expect(submitClientToolResult({ runId: run.runId, toolCallId: "two", userId: "u", sessionId: "s", result: "late" })).toBe(false);
  });

  test("rejects duplicate client-tool results", async () => {
    const run = createClientToolRun("u", "s");
    const pending = run.waitForResult("one");
    const result = { ok: true };
    expect(submitClientToolResult({ runId: run.runId, toolCallId: "one", userId: "u", sessionId: "s", result })).toBe(true);
    await expect(pending).resolves.toEqual(result);
    expect(submitClientToolResult({ runId: run.runId, toolCallId: "one", userId: "u", sessionId: "s", result })).toBe(false);
    run.close();
  });

  test("preserves the 50-step ceiling and PLAN permissions", () => {
    expect(RESOURCE_LIMITS.maxAgentSteps).toBe(50);
    expect("writeFile" in getToolContracts(Mode.PLAN)).toBe(false);
    expect("writeFile" in getToolContracts(Mode.BUILD)).toBe(true);
    expect("mcp_test__read_file" in getToolContracts(Mode.PLAN)).toBe(true);
    expect(isClientTool("mcp_test__read_file", Mode.PLAN)).toBe(true);
    const planTools = createTools(Mode.PLAN, async () => ({ ok: true }));
    expect(Object.keys(planTools)).toEqual(expect.arrayContaining([
      "mcp_test__read_file", "readFile", "listDirectory", "glob", "grep",
      "searchWeb", "openWebPage", "extractWebContent", "findOnPage",
    ]));
    expect("writeFile" in planTools).toBe(false);
    const planToolsWithIntegrations = createTools(
      Mode.PLAN,
      async () => ({ ok: true }),
      { userId: "user-1" },
    );
    expect("composio_github__search_issues" in planToolsWithIntegrations).toBe(true);
    expect(isClientTool("composio_github__search_issues", Mode.PLAN)).toBe(false);
  });

  test("classifies context, authentication, and rate-limit failures", () => {
    expect(classifyProviderError(new Error("maximum context length exceeded")).category).toBe("context_overflow");
    expect(classifyProviderError({ status: 401, message: "Unauthorized" }).category).toBe("authentication");
    expect(classifyProviderError(new Error("429 rate limit exceeded")).category).toBe("rate_limit");
    expect(classifyProviderError({ response: { status: 429 }, message: "provider unavailable" }).category).toBe("rate_limit");
    expect(classifyProviderError({ statusCode: 413, message: "request rejected" }).category).toBe("payload_too_large");
  });

  test("allows one context-overflow retry only before output or side effects", () => {
    expect(canRetryContextOverflow({ category: "context_overflow", recoveryAttempted: false, emittedPartCount: 0, historyCount: 4 })).toBe(true);
    expect(canRetryContextOverflow({ category: "context_overflow", recoveryAttempted: true, emittedPartCount: 0, historyCount: 4 })).toBe(false);
    expect(canRetryContextOverflow({ category: "context_overflow", recoveryAttempted: false, emittedPartCount: 1, historyCount: 4 })).toBe(false);
  });
});

