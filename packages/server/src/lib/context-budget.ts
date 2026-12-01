import type { ModeType, SupportedChatModelId } from "@owlcode/shared";
import type { ModelMessage } from "ai";
import { RESOURCE_LIMITS } from "./resource-limits";

export type ContextMessage = {
  role: "user" | "assistant";
  content: string;
  providerMessages?: ModelMessage[];
};

type ModelBudget = { contextWindow: number; maxOutputTokens: number; source: string };

export const MODEL_BUDGETS: Record<SupportedChatModelId, ModelBudget> = {
  "gemini-2.5-flash": { contextWindow: 1_048_576, maxOutputTokens: 65_536, source: "Google model documentation" },
  "gemini-3-flash-preview": { contextWindow: 1_048_576, maxOutputTokens: 65_536, source: "Google model documentation" },
  "openai/gpt-oss-120b": { contextWindow: 131_072, maxOutputTokens: 65_536, source: "Groq model documentation" },
  // NVIDIA documents up to 1M, but hosted/runtime configuration can be lower.
  // Use its documented default deployment context as the conservative ceiling.
  "nvidia/nemotron-3-ultra-550b-a55b": { contextWindow: 262_144, maxOutputTokens: 32_768, source: "NVIDIA NIM documentation (conservative default)" },
};

export function estimateTokens(text: string) {
  // Conservative local fallback when the provider does not expose preflight
  // counting. UTF-8 bytes cover non-ASCII/code-heavy input while lexical
  // units prevent whitespace-separated prose from being underestimated.
  const bytes = new TextEncoder().encode(text).byteLength;
  const lexicalUnits = text.match(/[\p{L}\p{N}_]+|[^\s]/gu)?.length ?? 0;
  return Math.max(Math.ceil(bytes / 3), lexicalUnits) + 4;
}

export function estimateModelRequestTokens(system: string, messages: unknown[], mode: ModeType) {
  const toolSchemaTokens = mode === "BUILD" ? 7_000 : 4_000;
  return estimateTokens(system) + estimateTokens(JSON.stringify(messages, (key, value) =>
    key === "providerMessages" ? undefined : value
  )) + toolSchemaTokens;
}

export function assertModelRequestFits(params: {
  system: string;
  messages: unknown[];
  mode: ModeType;
  contextWindow: number;
  reservedOutputTokens: number;
  safetyMarginTokens: number;
}) {
  const estimatedInputTokens = estimateModelRequestTokens(params.system, params.messages, params.mode);
  if (estimatedInputTokens + params.reservedOutputTokens + params.safetyMarginTokens > params.contextWindow) {
    throw new Error("Model step exceeds the configured context window");
  }
  return estimatedInputTokens;
}

function normalizeMessages(messages: ContextMessage[]) {
  // Do not merge adjacent messages: provider-native tool call/result sequences
  // are attached to individual persisted messages and must retain boundaries.
  return messages.map((message) => ({ ...message }));
}

function summaryOf(messages: ContextMessage[], maxCharacters: number) {
  const heading = "Earlier conversation (bounded structured extract; verify authoritative details in the repository):\n";
  if (maxCharacters <= heading.length) return "";
  const candidates = messages.flatMap((message, messageIndex) => {
    const content = message.content.replace(/\s+/g, " ").trim();
    const fragments = content.split(/(?<=[.!?])\s+|\s*[\r\n]+\s*/).filter(Boolean);
    return fragments.map((fragment, fragmentIndex) => ({
      text: `${message.role.toUpperCase()}: ${fragment}`,
      messageIndex,
      fragmentIndex,
      important: /\b(must|never|do not|don't|required?|constraint|decision|error|failed?|pending|next step|modified?|tested?)\b|(?:^|\s)[\w./-]+\.(?:ts|tsx|js|json|md|prisma)\b/i.test(fragment),
    }));
  });
  const prioritized = [...candidates].sort((a, b) =>
    Number(b.important) - Number(a.important) ||
    b.messageIndex - a.messageIndex ||
    b.fragmentIndex - a.fragmentIndex
  );
  const kept: string[] = [];
  let length = heading.length;
  for (const candidate of prioritized) {
    const remaining = maxCharacters - length - 1;
    if (remaining <= 0) break;
    const candidateLimit = Math.min(2_000, remaining);
    const line = candidate.text.length <= candidateLimit
      ? candidate.text
      : `${candidate.text.slice(0, Math.max(0, candidateLimit - 14))}… [truncated]`;
    if (!line || kept.includes(line)) continue;
    kept.push(line);
    length += line.length + 1;
  }
  if (kept.length === 0) return "";
  return `${heading}${kept.join("\n")}`;
}

export function budgetConversation(params: {
  modelId: SupportedChatModelId;
  system: string;
  messages: ContextMessage[];
  mode: ModeType;
  reservedOutputTokens?: number;
  safetyMarginTokens?: number;
}) {
  const model = MODEL_BUDGETS[params.modelId];
  const reservedOutputTokens = Math.min(params.reservedOutputTokens ?? RESOURCE_LIMITS.reservedOutputTokens, model.maxOutputTokens);
  const safetyMarginTokens = params.safetyMarginTokens ?? RESOURCE_LIMITS.contextSafetyMarginTokens;
  const toolSchemaTokens = params.mode === "BUILD" ? 7_000 : 4_000;
  const availableInputTokens = model.contextWindow - reservedOutputTokens - safetyMarginTokens - toolSchemaTokens;
  if (availableInputTokens <= 0) throw new Error("Invalid model context configuration");

  const messages = normalizeMessages(params.messages);
  const latest = messages.at(-1);
  if (!latest || latest.role !== "user") throw new Error("Conversation must end with the current user request");
  const baseTokens = estimateTokens(params.system) + estimateTokens(latest.content);
  if (baseTokens > availableInputTokens) {
    throw new Error("The current request and required instructions exceed this model's context window");
  }

  const fullHistoryTokens = estimateTokens(params.system) + messages.reduce(
    (total, message) => total + estimateTokens(message.content),
    0,
  );
  if (fullHistoryTokens <= availableInputTokens) {
    return {
      messages,
      estimatedInputTokens: fullHistoryTokens + toolSchemaTokens,
      reservedOutputTokens,
      safetyMarginTokens,
      effectiveContextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      compacted: false,
      omittedMessages: 0,
      estimate: true as const,
      source: model.source,
    };
  }

  const selected: ContextMessage[] = [latest];
  let usedTokens = baseTokens;
  const summaryReserveTokens = Math.min(4_096, Math.floor(availableInputTokens * 0.1));
  const recentHistoryLimit = availableInputTokens - summaryReserveTokens;
  let split = messages.length - 1;
  for (let index = messages.length - 2; index >= 0; index--) {
    const message = messages[index]!;
    const cost = estimateTokens(message.content);
    if (usedTokens + cost > recentHistoryLimit) break;
    selected.unshift(message);
    usedTokens += cost;
    split = index;
  }

  let compacted = split > 0;
  if (compacted) {
    const summaryBudgetTokens = Math.max(0, availableInputTokens - usedTokens - 4);
    const summary = summaryOf(messages.slice(0, split), summaryBudgetTokens * 3);
    if (summary) {
      selected.unshift({ role: selected[0]?.role === "user" ? "assistant" : "user", content: summary });
      usedTokens += estimateTokens(summary);
    }
  }

  const estimatedInputTokens = usedTokens + toolSchemaTokens;
  if (estimatedInputTokens + reservedOutputTokens + safetyMarginTokens > model.contextWindow) {
    throw new Error("Compacted conversation exceeds the configured context window");
  }

  return {
    messages: selected,
    estimatedInputTokens,
    reservedOutputTokens,
    safetyMarginTokens,
    effectiveContextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    compacted,
    omittedMessages: compacted ? split : 0,
    estimate: true as const,
    source: model.source,
  };
}

