import { randomUUID } from "node:crypto";
import type { LanguageModelUsage } from "ai";
import { MessageStatus } from "@owlcode/database/enums";
import {
  messagePartsSchema,
  toolcallArgsSchema,
  type ChatStreamEvent,
  type MessagePart,
  type ModeType,
  type SupportedChatModelId,
} from "@owlcode/shared";
import { appendSessionMessage, type StoredMessagePart } from "../../lib/conversation-store";
import type { ContextMessage } from "../../lib/context-budget";
import { calculateCreditsForUsage } from "../../lib/credits";
import { classifyProviderError } from "../../lib/error-message";
import { ingestAiUsage } from "../../lib/polar";
import { RESOURCE_LIMITS } from "../../lib/resource-limits";
import { serializeToolResult } from "../../lib/tool-result";
import { startAiExecution } from "./ai-execution";
import { createToolCoordinator } from "./tool-coordinator";

type Stream = {
  aborted: boolean;
  writeSSE(input: { event: string; data: string }): Promise<unknown>;
};

export type ChatGenerationRequest = {
  sessionId: string;
  userId: string;
  model: SupportedChatModelId;
  cwd: string | null;
  history: ContextMessage[];
  mode: ModeType;
  abortController: AbortController;
  clientToolsEnabled: boolean;
  responseToId: string;
  replacesId?: string;
  contextRecoveryAttempted?: boolean;
};

function clientParts(parts: MessagePart[]): StoredMessagePart[] {
  return parts.map((part) => part.type === "tool-call" ? {
    type: `tool-${part.name}`,
    toolCallId: part.id,
    input: part.args,
    state: part.result ? "output-available" : "input-available",
    output: part.result,
  } : part);
}

async function emit(stream: Stream, event: string, payload: ChatStreamEvent) {
  await stream.writeSSE({ event, data: JSON.stringify(payload) });
}

export function canRetryContextOverflow(params: {
  category: string;
  recoveryAttempted: boolean;
  emittedPartCount: number;
  historyCount: number;
}) {
  return params.category === "context_overflow" && !params.recoveryAttempted &&
    params.emittedPartCount === 0 && params.historyCount > 1;
}

export async function orchestrateChatGeneration(stream: Stream, request: ChatGenerationRequest): Promise<void> {
  const startedAt = Date.now();
  const timeout = setTimeout(() => request.abortController.abort(
    new Error("Generation exceeded the configured time limit")
  ), RESOURCE_LIMITS.generationTimeoutMs);
  const tools = createToolCoordinator({
    mode: request.mode,
    userId: request.userId,
    sessionId: request.sessionId,
    clientToolsEnabled: request.clientToolsEnabled,
    currentRequest: request.history.at(-1)?.content ?? "",
  });
  const parts: MessagePart[] = [];
  let generatedCharacters = 0;
  let usage: LanguageModelUsage | undefined;
  let execution: ReturnType<typeof startAiExecution> | undefined;

  const persistAssistant = async (status: MessageStatus) => {
    const content = parts.filter((part) => part.type === "text").map((part) => part.text).join("");
    return appendSessionMessage({
      sessionId: request.sessionId,
      userId: request.userId,
      replyToId: request.responseToId,
      replacesId: request.replacesId,
      message: {
        id: randomUUID(), role: "assistant", status, model: request.model,
        content, parts: clientParts(messagePartsSchema.parse(parts)), mode: request.mode,
        metadata: { mode: request.mode, model: request.model, durationMs: Date.now() - startedAt, status },
      },
    });
  };
  const bill = async (messageId: string, status: "complete" | "interrupted") => {
    if (!usage || !execution) return;
    try {
      const { credits } = calculateCreditsForUsage({
        provider: execution.resolvedModel.provider,
        model: execution.resolvedModel.modelId,
        usage,
      });
      await ingestAiUsage({
        externalCustomerId: request.userId,
        eventId: `chat-message:${messageId}:${status}`,
        credits,
      });
    } catch (error) {
      console.error("Failed to ingest Polar AI usage for chat message", {
        error, sessionId: request.sessionId, messageId, userId: request.userId,
      });
    }
  };
  const persistInterrupted = async () => {
    if (parts.length === 0) return;
    const message = await persistAssistant(MessageStatus.INTERRUPTED);
    await bill(message.id, "interrupted");
  };

  try {
    execution = startAiExecution({
      modelId: request.model, cwd: request.cwd, mode: request.mode,
      history: request.history, tools: tools.tools,
      explicitWebTool: tools.explicitWebTool,
      abortSignal: request.abortController.signal,
    });
    const context = execution.context;
    console.info("AI context budget", {
      provider: execution.resolvedModel.provider, model: execution.resolvedModel.modelId,
      estimatedInputTokens: context.estimatedInputTokens, contextWindow: context.effectiveContextWindow,
      reservedOutputTokens: context.reservedOutputTokens, safetyMarginTokens: context.safetyMarginTokens,
      historyCount: request.history.length, compacted: context.compacted, omittedMessages: context.omittedMessages,
    });

    for await (const part of execution.result.fullStream) {
      if (stream.aborted) break;
      if (part.type === "reasoning-delta" || part.type === "text-delta") {
        generatedCharacters += part.text.length;
        if (generatedCharacters > RESOURCE_LIMITS.maxGeneratedCharacters) {
          throw new Error("Generation exceeded the configured output size limit");
        }
        const type = part.type === "reasoning-delta" ? "reasoning" : "text";
        const previous = parts.at(-1);
        if (previous?.type === type) previous.text += part.text;
        else parts.push({ type, text: part.text });
        await emit(stream, part.type, {
          type: type === "reasoning" ? "reasoning-data" : "text-delta",
          text: part.text,
        });
      } else if (part.type === "tool-call") {
        const args = toolcallArgsSchema.parse(part.input);
        const client = tools.isClientTool(part.toolName);
        parts.push({ type: "tool-call", id: part.toolCallId, name: part.toolName, args });
        await emit(stream, "tool-call", {
          type: "tool-call",
          ...(client && tools.clientRun ? { runId: tools.clientRun.runId } : {}),
          toolCallId: part.toolCallId, toolName: part.toolName, args,
          execution: client ? "client" : "server",
        });
      } else if (part.type === "tool-result") {
        const result = serializeToolResult(part.output).text;
        const call = parts.find((candidate): candidate is Extract<MessagePart, { type: "tool-call" }> =>
          candidate.type === "tool-call" && candidate.id === part.toolCallId);
        if (call) call.result = result;
        await emit(stream, "tool-result", { type: "tool-result", toolCallId: part.toolCallId, result });
      } else if (part.type === "error") throw part.error;
      else if (part.type === "finish") usage = part.totalUsage;
    }

    if (stream.aborted || request.abortController.signal.aborted) {
      await persistInterrupted();
      return;
    }
    const message = await persistAssistant(MessageStatus.COMPLETE);
    await bill(message.id, "complete");
    await emit(stream, "done", {
      type: "done", messageId: message.id, durationMs: Date.now() - startedAt,
    });
  } catch (error) {
    if (request.abortController.signal.aborted) {
      await persistInterrupted();
      if (!stream.aborted && request.abortController.signal.reason instanceof Error) {
        await emit(stream, "error", { type: "error", message: request.abortController.signal.reason.message });
      }
      return;
    }
    const classified = classifyProviderError(error);
    if (canRetryContextOverflow({
      category: classified.category,
      recoveryAttempted: request.contextRecoveryAttempted ?? false,
      emittedPartCount: parts.length,
      historyCount: request.history.length,
    })) {
      tools.close();
      return orchestrateChatGeneration(stream, {
        ...request,
        history: [request.history.at(-1)!],
        contextRecoveryAttempted: true,
      });
    }
    const message = classified.category === "context_overflow"
      ? "This conversation still exceeds the selected model's context window after safe compaction. Start a new session or narrow the request."
      : classified.message;
    await appendSessionMessage({
      sessionId: request.sessionId, userId: request.userId, replyToId: request.responseToId,
      message: {
        id: randomUUID(), role: "error", status: MessageStatus.COMPLETE,
        model: request.model, content: message, parts: [{ type: "text", text: message }],
        mode: request.mode,
        metadata: { mode: request.mode, model: request.model, status: MessageStatus.COMPLETE },
      },
    });
    await emit(stream, "error", { type: "error", message });
  } finally {
    clearTimeout(timeout);
    tools.close();
  }
}
