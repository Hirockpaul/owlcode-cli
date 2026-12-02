import { describe, expect, test } from "bun:test";
import { buildSystemPrompt } from "./system-prompt";

describe("system prompt: research pages and previews", () => {
  const build = buildSystemPrompt({ cwd: "/project", mode: "BUILD" });
  const plan = buildSystemPrompt({ cwd: "/project", mode: "PLAN" });

  test("BUILD mode tells the model how to research, write and publish a page", () => {
    expect(build).toContain("Research pages and previews");
    expect(build).toContain("searchWeb");
    expect(build).toContain(".owlcode/previews/<short-slug>/index.html");
    expect(build).toContain("startPreview");
    expect(build).toContain("Sources");
    expect(build).toContain("link is public");
  });

  test("PLAN mode never mentions publishing tools", () => {
    expect(plan).not.toContain("startPreview");
    expect(plan).not.toContain("Research pages and previews");
  });
});
