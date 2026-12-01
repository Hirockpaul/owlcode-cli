import type { Message } from "../hooks/use-chat";

export function getSessionActivity(messages: Message[]) {
  const inspected = new Set<string>();
  let changesMade = 0;

  for (const message of messages) {
    for (const part of message.parts) {
      if (!part.type.startsWith("tool-") || !("input" in part)) continue;
      const tool = part.type.slice("tool-".length);
      const input = part.input && typeof part.input === "object"
        ? part.input as Record<string, unknown>
        : {};
      const path = typeof input.path === "string" ? input.path : null;
      if (path && ["readFile", "grep", "glob", "listDirectory"].includes(tool)) inspected.add(path);
      if (part.state === "output-available" && ["writeFile", "editFile"].includes(tool)) changesMade += 1;
    }
  }

  return { filesInspected: inspected.size, changesMade };
}

export function summarizeToolOutput(state: string | undefined, output: unknown): string | null {
  if (state !== "output-available" || output == null) return null;
  if (typeof output !== "object") return String(output).slice(0, 120);
  const value = output as Record<string, unknown>;
  if (typeof value.content === "string") return `Read ${value.content.split("\n").length} lines`;
  if (Array.isArray(value.entries)) return `Found ${value.entries.length} entries`;
  if (Array.isArray(value.files)) return `Found ${value.files.length} files`;
  if (Array.isArray(value.matches)) return `Found ${value.matches.length} matches`;
  if (typeof value.bytesWritten === "number") return `Wrote ${value.bytesWritten} bytes`;
  if (typeof value.exitCode === "number") return `Exited with code ${value.exitCode}`;
  if (value.success === true) return "Completed";
  return null;
}
