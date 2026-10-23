import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  executeMcpTestReadFile,
  executeMcpTestReadFileInRoot,
  mcpTestServerCommand,
} from "./test-client";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "owlcode-mcp-integration-"));
  await writeFile(resolve(root, "inside.txt"), "inside\n", "utf8");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("trusted MCP stdio test tool", () => {
  test("discovers the fixed tool and rejects unknown tools", async () => {
    const transport = new StdioClientTransport({ ...mcpTestServerCommand(root), stderr: "pipe" });
    const client = new Client({ name: "test", version: "1" });
    try {
      await client.connect(transport);
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["read_file"]);
      await expect(client.callTool({ name: "unknown", arguments: {} })).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  test("reads inside the isolated directory", async () => {
    const result = await executeMcpTestReadFileInRoot({ path: "inside.txt" }, root);
    expect(JSON.stringify(result)).toContain("inside\\n");
  });

  test("rejects traversal, absolute paths, and symlink escapes", async () => {
    const outside = await mkdtemp(resolve(tmpdir(), "owlcode-mcp-outside-"));
    await writeFile(resolve(outside, "secret.txt"), "secret", "utf8");
    await symlink(resolve(outside, "secret.txt"), resolve(root, "link.txt"));
    try {
      await expect(executeMcpTestReadFileInRoot({ path: "../secret.txt" }, root)).rejects.toThrow("outside");
      await expect(executeMcpTestReadFileInRoot({ path: resolve(outside, "secret.txt") }, root)).rejects.toThrow("Absolute");
      await expect(executeMcpTestReadFileInRoot({ path: "link.txt" }, root)).rejects.toThrow("outside");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("rejects invalid arguments and oversized files", async () => {
    await writeFile(resolve(root, "large.txt"), "x".repeat(256 * 1024 + 1), "utf8");
    await expect(executeMcpTestReadFileInRoot({ path: "large.txt" }, root)).rejects.toThrow("exceeds");
    await expect(executeMcpTestReadFileInRoot({ path: "" }, root)).rejects.toThrow();
  });

  test("handles server crash, timeout, and cancellation", async () => {
    const crashing = { command: process.execPath, args: ["-e", "process.exit(7)"], env: {} };
    await expect(executeMcpTestReadFileInRoot({ path: "inside.txt" }, root, {
      command: crashing,
      timeoutMs: 1_000,
    })).rejects.toThrow();

    const hanging = { command: process.execPath, args: ["-e", "await new Promise(() => {})"], env: {} };
    await expect(executeMcpTestReadFileInRoot({ path: "inside.txt" }, root, {
      command: hanging,
      timeoutMs: 20,
    })).rejects.toThrow();

    const controller = new AbortController();
    controller.abort(new Error("cancelled by test"));
    await expect(executeMcpTestReadFile({ path: "fixture.txt" }, controller.signal)).rejects.toThrow();
  });
});
