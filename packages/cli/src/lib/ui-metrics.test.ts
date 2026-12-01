import { describe, expect, test } from "bun:test";
import type { Message } from "../hooks/use-chat";
import { getSessionActivity, summarizeToolOutput } from "./ui-metrics";

describe("terminal UI metrics", () => {
  test("counts unique inspected files and only completed changes", () => {
    const messages = [{
      id: "assistant-1",
      role: "assistant",
      parts: [
        { type: "tool-readFile", toolCallId: "1", input: { path: "src/a.ts" }, state: "output-available" },
        { type: "tool-readFile", toolCallId: "2", input: { path: "src/a.ts" }, state: "output-available" },
        { type: "tool-editFile", toolCallId: "3", input: { path: "src/a.ts" }, state: "output-available" },
        { type: "tool-writeFile", toolCallId: "4", input: { path: "src/b.ts" }, state: "input-available" },
      ],
    }] as Message[];

    expect(getSessionActivity(messages)).toEqual({ filesInspected: 1, changesMade: 1 });
  });

  test("summarizes common tool results without inventing output", () => {
    expect(summarizeToolOutput("output-available", { content: "one\ntwo\nthree" })).toBe("Read 3 lines");
    expect(summarizeToolOutput("output-available", { matches: [1, 2] })).toBe("Found 2 matches");
    expect(summarizeToolOutput("input-available", { success: true })).toBeNull();
  });
});
