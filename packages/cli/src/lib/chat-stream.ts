import type { ChatStreamEvent, ModeType, SupportedChatModelId } from "@owlcode/shared";

export type ChatMessageMetadata = {
  mode?: ModeType;
  model?: SupportedChatModelId | string;
  durationMs?: number;
};

export type TextPart = {
  type: "text" | "reasoning";
  text: string;
};

export type ToolPart = {
  type: `tool-${string}`;
  toolCallId: string;
  input?: unknown;
  state?: "input-available" | "output-available" | "output-error";
  output?: unknown;
  errorText?: string;
};

export type Message = {
  id: string;
  role: "user" | "assistant" | "error";
  parts: (TextPart | ToolPart)[];
  metadata?: ChatMessageMetadata;
};

export function appendTextPart(parts: Message["parts"], type: "text" | "reasoning", text: string) {
  const last = parts[parts.length - 1];

  if (last?.type === type && "text" in last) {
    return [...parts.slice(0, -1), { ...last, text: last.text + text }];
  }

  return [...parts, { type, text }];
}

export function parseSseEvents(chunk: string) {
  return chunk
    .split("\n\n")
    .map((eventBlock) => {
      const data = eventBlock
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trimStart())
        .join("\n");

      return data ? (JSON.parse(data) as ChatStreamEvent) : null;
    })
    .filter((event): event is ChatStreamEvent => event != null);
}

/**
 * Applies one stream event to an assistant message. Events that need side
 * effects (local tool execution) or end the stream ("error") are handled by the
 * caller; for those this returns the message unchanged.
 */
export function applyStreamEvent(message: Message, event: ChatStreamEvent): Message {
  switch (event.type) {
    case "reasoning-data":
      return { ...message, parts: appendTextPart(message.parts, "reasoning", event.text) };
    case "text-delta":
      return { ...message, parts: appendTextPart(message.parts, "text", event.text) };
    case "tool-call":
      return {
        ...message,
        parts: [
          ...message.parts,
          {
            type: `tool-${event.toolName}`,
            toolCallId: event.toolCallId,
            input: event.args,
            state: "input-available",
          },
        ],
      };
    case "tool-result":
      return {
        ...message,
        parts: message.parts.map((part) =>
          part.type.startsWith("tool-") && "toolCallId" in part && part.toolCallId === event.toolCallId
            ? { ...part, state: "output-available" as const, output: event.result }
            : part,
        ),
      };
    case "done":
      return {
        ...message,
        id: event.messageId,
        metadata: { ...message.metadata, durationMs: event.durationMs },
      };
    default:
      return message;
  }
}
