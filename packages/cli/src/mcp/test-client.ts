import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

export const MCP_TEST_TOOL = "mcp_test__read_file";
export const MCP_TEST_FIXTURE = "fixture.txt";
const MCP_TOOL_TIMEOUT_MS = 10_000;

type ChildCommand = {
  command: string;
  args: string[];
  env: Record<string, string>;
};

export function mcpTestServerCommand(root: string): ChildCommand {
  const executable = process.execPath;
  const sourceEntry = resolve(dirname(fileURLToPath(import.meta.url)), "..", "index.tsx");
  const args = basename(executable).startsWith("bun")
    ? [sourceEntry, "--mcp-test-server"]
    : ["--mcp-test-server"];
  return { command: executable, args, env: { OWLCODE_MCP_TEST_ROOT: root } };
}

function toolError(result: { isError?: boolean; content?: unknown }) {
  if (!result.isError) return null;
  const text = Array.isArray(result.content)
    ? result.content.find((item): item is { type: "text"; text: string } =>
      typeof item === "object" && item !== null && "type" in item && item.type === "text" &&
      "text" in item && typeof item.text === "string")?.text
    : undefined;
  return text ?? "MCP test tool failed";
}

export async function executeMcpTestReadFile(input: { path: string }, abortSignal?: AbortSignal) {
  const root = await mkdtemp(resolve(tmpdir(), "owlcode-mcp-test-"));
  await writeFile(resolve(root, MCP_TEST_FIXTURE), "OwlCode MCP stdio test fixture\n", "utf8");
  try {
    return await executeMcpTestReadFileInRoot(input, root, { abortSignal });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function executeMcpTestReadFileInRoot(
  input: { path: string },
  root: string,
  options: {
    abortSignal?: AbortSignal;
    timeoutMs?: number;
    command?: ChildCommand;
  } = {},
) {
  const transport = new StdioClientTransport({
    ...(options.command ?? mcpTestServerCommand(root)),
    stderr: "pipe",
  });
  const client = new Client({ name: "owlcode-cli", version: "1.0.0" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutController = new AbortController();
  const abort = () => timeoutController.abort(options.abortSignal?.reason ?? new Error("MCP tool execution cancelled"));
  options.abortSignal?.addEventListener("abort", abort, { once: true });

  try {
    if (options.abortSignal?.aborted) abort();
    timer = setTimeout(() => timeoutController.abort(new Error("MCP test tool timed out")), options.timeoutMs ?? MCP_TOOL_TIMEOUT_MS);
    await client.connect(transport, { signal: timeoutController.signal });
    const discovered = await client.listTools(undefined, { signal: timeoutController.signal });
    if (!discovered.tools.some((tool) => tool.name === "read_file")) {
      throw new Error("Trusted MCP test server did not expose read_file");
    }
    const result = await client.callTool({ name: "read_file", arguments: input }, {
      signal: timeoutController.signal,
    });
    const error = toolError(result);
    if (error) throw new Error(error);
    return result;
  } finally {
    if (timer) clearTimeout(timer);
    options.abortSignal?.removeEventListener("abort", abort);
    await client.close().catch(() => undefined);
  }
}
