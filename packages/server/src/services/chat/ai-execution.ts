import { pruneMessages, stepCountIs, streamText, type ToolSet } from "ai";
import type { ModeType, SupportedChatModelId } from "@owlcode/shared";
import { buildSystemPrompt } from "../../../system-prompt";
import { assertModelRequestFits, budgetConversation, type ContextMessage } from "../../lib/context-budget";
import { resolveChatModel } from "../../lib/model";
import { RESOURCE_LIMITS } from "../../lib/resource-limits";
import type { ExplicitServerToolName } from "../../tools";

export function startAiExecution(params: {
  modelId: SupportedChatModelId;
  cwd: string | null;
  mode: ModeType;
  history: ContextMessage[];
  tools: ToolSet;
  explicitWebTool?: ExplicitServerToolName;
  abortSignal: AbortSignal;
}) {
  const resolvedModel = resolveChatModel(params.modelId);
  const system = buildSystemPrompt({ cwd: params.cwd, mode: params.mode });
  const context = budgetConversation({
    modelId: resolvedModel.modelId,
    system,
    messages: params.history,
    mode: params.mode,
  });
  const result = streamText({
    model: resolvedModel.model,
    system,
    messages: context.messages.flatMap((message) =>
      message.providerMessages ?? [{ role: message.role, content: message.content }]
    ),
    tools: params.tools,
    maxOutputTokens: context.reservedOutputTokens,
    stopWhen: stepCountIs(RESOURCE_LIMITS.maxAgentSteps),
    prepareStep: ({ stepNumber, messages }) => {
      let stepMessages = messages;
      try {
        assertModelRequestFits({
          system,
          messages: stepMessages,
          mode: params.mode,
          contextWindow: context.effectiveContextWindow,
          reservedOutputTokens: context.reservedOutputTokens,
          safetyMarginTokens: context.safetyMarginTokens,
        });
      } catch {
        stepMessages = pruneMessages({
          messages,
          reasoning: "before-last-message",
          toolCalls: "before-last-4-messages",
          emptyMessages: "remove",
        });
        assertModelRequestFits({
          system,
          messages: stepMessages,
          mode: params.mode,
          contextWindow: context.effectiveContextWindow,
          reservedOutputTokens: context.reservedOutputTokens,
          safetyMarginTokens: context.safetyMarginTokens,
        });
      }
      return {
        messages: stepMessages,
        ...(params.explicitWebTool
          ? { toolChoice: stepNumber === 0
              ? { type: "tool" as const, toolName: params.explicitWebTool }
              : "auto" as const }
          : {}),
      };
    },
    abortSignal: params.abortSignal,
    providerOptions: resolvedModel.providerOptions,
  });
  return { result, resolvedModel, context };
}
