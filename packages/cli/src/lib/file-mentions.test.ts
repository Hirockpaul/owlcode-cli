import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findActiveMention, getMentionCandidates } from "./file-mentions";

describe("findActiveMention", () => {
  test("finds a mention at the cursor", () => {
    expect(findActiveMention("look at @src/ind", 16)).toEqual({ start: 8, end: 16, query: "src/ind" });
  });

  test("returns an empty query for a bare @", () => {
    expect(findActiveMention("@", 1)).toEqual({ start: 0, end: 1, query: "" });
  });

  test("returns null when there is no mention", () => {
    expect(findActiveMention("hello world", 5)).toBeNull();
  });

  test("ignores @ inside a word such as an email address", () => {
    expect(findActiveMention("mail me at a@b.com", 18)).toBeNull();
  });

  test("returns null when the cursor is outside the mention", () => {
    expect(findActiveMention("@src and more", 10)).toBeNull();
  });

  test("clamps an out-of-range cursor offset", () => {
    expect(findActiveMention("@abc", 99)?.query).toBe("abc");
  });
});

describe("getMentionCandidates", () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "owlcode-mentions-"));
    await mkdir(join(root, "src", "deep"), { recursive: true });
    await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
    await mkdir(join(root, ".hidden"));
    await writeFile(join(root, "README.md"), "");
    await writeFile(join(root, "src", "index.ts"), "");
    await writeFile(join(root, "src", "deep", "needle.ts"), "");
    await writeFile(join(root, "node_modules", "pkg", "needle.js"), "");
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("lists directories first and hides dotfiles", async () => {
    const result = await getMentionCandidates("", root);
    expect(result.map((item) => item.path)).toEqual(["node_modules/", "src/", "README.md"]);
  });

  test("filters by case-insensitive prefix", async () => {
    const result = await getMentionCandidates("read", root);
    expect(result).toEqual([{ path: "README.md", kind: "file" }]);
  });

  test("lists inside a subdirectory", async () => {
    const result = await getMentionCandidates("src/", root);
    expect(result.map((item) => item.path)).toEqual(["src/deep/", "src/index.ts"]);
  });

  test("shows hidden entries only when the prefix starts with a dot", async () => {
    const result = await getMentionCandidates(".", root);
    expect(result.map((item) => item.path)).toEqual([".hidden/"]);
  });

  test("falls back to a recursive search and skips node_modules", async () => {
    const result = await getMentionCandidates("needle", root);
    expect(result.map((item) => item.path)).toEqual(["src/deep/needle.ts"]);
  });

  test("rejects absolute paths and paths that escape the root", async () => {
    expect(await getMentionCandidates("/etc", root)).toEqual([]);
    expect(await getMentionCandidates("../", root)).toEqual([]);
  });

  test("returns an empty list for a missing directory", async () => {
    expect(await getMentionCandidates("nope/x", root)).toEqual([]);
  });
});
