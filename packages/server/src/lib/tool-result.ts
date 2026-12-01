import { RESOURCE_LIMITS } from "./resource-limits";

export type SerializedToolResult = {
  value: unknown;
  text: string;
  bytes: number;
  truncated: boolean;
};

function jsonReplacer(_key: string, value: unknown) {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "undefined") {
    throw new Error("Tool result contains a value that cannot be serialized");
  }
  return value;
}

export function serializeToolResult(
  value: unknown,
  options: { maxBytes?: number; maxContextCharacters?: number } = {},
): SerializedToolResult {
  const maxBytes = options.maxBytes ?? RESOURCE_LIMITS.maxSerializedToolResultBytes;
  const maxContextCharacters = options.maxContextCharacters ?? RESOURCE_LIMITS.maxToolContextCharacters;
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value, jsonReplacer);
  } catch {
    throw new Error("Tool result is not JSON-serializable");
  }
  if (typeof text !== "string") throw new Error("Tool result is not JSON-serializable");

  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > maxBytes) throw new Error(`Tool result exceeds the ${maxBytes} byte limit`);

  if (text.length <= maxContextCharacters) {
    return { value, text, bytes, truncated: false };
  }

  const omittedCharacters = text.length - maxContextCharacters;
  const fullMarker = `\n\n[Tool result truncated: ${omittedCharacters} characters omitted; refine the tool request to retrieve a smaller excerpt.]`;
  const marker = fullMarker.length <= maxContextCharacters
    ? fullMarker
    : "[truncated]".slice(0, maxContextCharacters);
  const boundedText = `${text.slice(0, Math.max(0, maxContextCharacters - marker.length))}${marker}`;
  return {
    value: { truncated: true, totalCharacters: text.length, content: boundedText },
    text: boundedText,
    bytes,
    truncated: true,
  };
}

