import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

const MAX_TEST_FILE_BYTES = 256 * 1024;

function assertInside(root: string, candidate: string) {
  const rel = relative(root, candidate);
  if (!rel || rel === ".") throw new Error("A file path is required");
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("Path is outside the isolated MCP test directory");
  }
}

export async function startMcpTestServer() {
  const configuredRoot = process.env.OWLCODE_MCP_TEST_ROOT;
  if (!configuredRoot || !isAbsolute(configuredRoot)) {
    throw new Error("Missing isolated MCP test root");
  }
  const root = await realpath(configuredRoot);
  const server = new McpServer({ name: "owlcode-mcp-test", version: "1.0.0" });

  server.registerTool("read_file", {
    description: "Read one UTF-8 file inside the isolated MCP test directory.",
    inputSchema: z.object({ path: z.string().min(1) }).strict(),
  }, async ({ path }) => {
    if (isAbsolute(path)) throw new Error("Absolute paths are not allowed");
    const lexicalPath = resolve(root, path);
    assertInside(root, lexicalPath);
    const resolvedPath = await realpath(lexicalPath);
    assertInside(root, resolvedPath);
    const file = Bun.file(resolvedPath);
    if (file.size > MAX_TEST_FILE_BYTES) {
      throw new Error(`File exceeds the ${MAX_TEST_FILE_BYTES} byte MCP test limit`);
    }
    return { content: [{ type: "text", text: await readFile(resolvedPath, "utf8") }] };
  });

  await serveStdio(() => server);
}
