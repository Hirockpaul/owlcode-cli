import { mkdir, readFile, readdir, realpath, stat, writeFile } from "fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "path";
import { toolInputSchemas, Mode, type ModeType } from "@owlcode/shared";
import type { LocalPermissionRequest } from "./local-permissions";
import { createConnection } from "node:net";
import { executeMcpTestReadFile, MCP_TEST_TOOL } from "../mcp/test-client";
import { previewManager } from "./preview/manager";

const MAX_FILE_SIZE = 10_000;
const MAX_RESULTS = 200;
const MAX_MATCHES = 50;
const MAX_OUTPUT = 20_000;
const DEFAULT_TIMEOUT = 30_000;

function resolveInsideCwd(path: string) {
  const cwd = getLocalProjectDirectory();
  const resolved = resolve(cwd, path);
  const rel = relative(cwd, resolved);

  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("Path is outside the project directory");
  }

  return { cwd, resolved };
}

async function assertNoSymlinkEscape(path: string) {
  const realCwd = await realpath(getLocalProjectDirectory());
  let candidate = path;

  while (true) {
    try {
      const realCandidate = await realpath(candidate);
      const rel = relative(realCwd, realCandidate);
      if (rel.startsWith("..") || isAbsolute(rel)) {
        throw new Error("Path is outside the project directory");
      }
      return;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      const parent = dirname(candidate);
      if (parent === candidate) throw error;
      candidate = parent;
    }
  }
}

export function getLocalProjectDirectory() {
  const cwd = process.cwd();
  return cwd.endsWith("/packages/cli")
    ? resolve(cwd, "..", "..")
    : cwd;
}

function truncate(value: string, limit: number) {
  return value.length > limit
    ? `${value.slice(0, limit)}\n... (truncated, ${value.length} total chars)`
    : value;
}

type AuthorizeLocalTool = (request: LocalPermissionRequest) => Promise<boolean>;

function isPortOpen(port: number) {
  return new Promise<boolean>((resolvePort) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const finish = (open: boolean) => { socket.destroy(); resolvePort(open); };
    socket.setTimeout(1_000, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function requirePermission(
  authorize: AuthorizeLocalTool,
  request: LocalPermissionRequest,
) {
  if (!await authorize(request)) throw new Error("Permission denied by user");
}

export async function executeLocalTool(
  toolName: string,
  input: unknown,
  mode: ModeType,
  authorize: AuthorizeLocalTool,
  abortSignal?: AbortSignal,
) {
  if (mode === Mode.PLAN && ![MCP_TEST_TOOL, "readFile", "listDirectory", "glob", "grep"].includes(toolName)) {
    throw new Error(`Tool ${toolName} is not available in PLAN mode`);
  }

  switch (toolName) {
    case MCP_TEST_TOOL: {
      const parsed = toolInputSchemas.mcp_test__read_file.parse(input);
      return executeMcpTestReadFile(parsed, abortSignal);
    }
    case "readFile": {
      const { path } = toolInputSchemas.readFile.parse(input);
      const { resolved } = resolveInsideCwd(path);
      await requirePermission(authorize, { access: "read", path: dirname(resolved) });
      await assertNoSymlinkEscape(resolved);
      const content = await readFile(resolved, "utf-8");
      return content.length > MAX_FILE_SIZE
        ? { content: content.slice(0, MAX_FILE_SIZE), truncated: true, totalLength: content.length }
        : { content };
    }
    case "listDirectory": {
      const { path } = toolInputSchemas.listDirectory.parse(input);
      const { cwd, resolved } = resolveInsideCwd(path);
      await requirePermission(authorize, { access: "read", path: resolved });
      await assertNoSymlinkEscape(resolved);
      const entries = await readdir(resolved);
      const results: { name: string; type: "file" | "directory" }[] = [];

      for (const entry of entries) {
        if (entry.startsWith(".") || entry === "node_modules") continue;
        const info = await stat(join(resolved, entry));
        results.push({ name: entry, type: info.isDirectory() ? "directory" : "file" });
      }

      results.sort((a, b) =>
        a.type !== b.type ? (a.type === "directory" ? -1 : 1) : a.name.localeCompare(b.name),
      );
      return { path: relative(cwd, resolved) || ".", entries: results };
    }
    case "glob": {
      const { pattern, path } = toolInputSchemas.glob.parse(input);
      const { cwd, resolved } = resolveInsideCwd(path);
      await requirePermission(authorize, { access: "read", path: resolved });
      await assertNoSymlinkEscape(resolved);
      const glob = new Bun.Glob(pattern);
      const files: string[] = [];
      let truncated = false;

      for await (const match of glob.scan({ cwd: resolved, dot: false, onlyFiles: true })) {
        if (match.includes("node_modules")) continue;
        if (files.length >= MAX_RESULTS) {
          truncated = true;
          break;
        }
        files.push(relative(cwd, resolve(resolved, match)));
      }

      files.sort();
      return { files, ...(truncated ? { truncated: true } : {}) };
    }
    case "grep": {
      const { pattern, path, include } = toolInputSchemas.grep.parse(input);
      const { cwd, resolved } = resolveInsideCwd(path);
      await requirePermission(authorize, { access: "read", path: resolved });
      await assertNoSymlinkEscape(resolved);
      const args = [
        "-rn",
        "--color=never",
        "--exclude-dir=node_modules",
        "--exclude-dir=.git",
        "-E",
      ];
      if (include) args.push(`--include=${include}`);
      args.push(pattern, resolved);

      const proc = Bun.spawn(["grep", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      const exitCode = await proc.exited;

      if (exitCode !== 0 && exitCode !== 1) throw new Error(`grep failed: ${stderr.trim()}`);
      if (!stdout.trim()) return { matches: [], message: "No matches found" };

      const lines = stdout.trim().split("\n");
      const matches: { file: string; line: number; content: string }[] = [];
      let truncated = false;

      for (const line of lines) {
        if (matches.length >= MAX_MATCHES) {
          truncated = true;
          break;
        }
        const match = line.match(/^(.+?):(\d+):(.*)$/);
        if (match) {
          matches.push({
            file: relative(cwd, match[1]!),
            line: Number(match[2]),
            content: match[3]!,
          });
        }
      }

      return { matches, ...(truncated ? { truncated: true, totalMatches: lines.length } : {}) };
    }
    case "writeFile": {
      const { path, content } = toolInputSchemas.writeFile.parse(input);
      const { cwd, resolved } = resolveInsideCwd(path);
      await requirePermission(authorize, { access: "write", path: dirname(resolved) });
      await assertNoSymlinkEscape(dirname(resolved));
      await mkdir(dirname(resolved), { recursive: true });
      await writeFile(resolved, content, "utf-8");
      return {
        success: true as const,
        path: relative(cwd, resolved),
        bytesWritten: Buffer.byteLength(content, "utf-8"),
      };
    }
    case "editFile": {
      const { path, oldString, newString } = toolInputSchemas.editFile.parse(input);
      const { cwd, resolved } = resolveInsideCwd(path);
      await requirePermission(authorize, { access: "write", path: dirname(resolved) });
      await assertNoSymlinkEscape(resolved);
      const content = await readFile(resolved, "utf-8");
      const occurrences = content.split(oldString).length - 1;

      if (occurrences === 0) throw new Error("oldString not found in file");
      if (occurrences > 1) throw new Error(`oldString is ambiguous; found ${occurrences} matches`);

      await writeFile(resolved, content.replace(oldString, newString), "utf-8");
      return { success: true as const, path: relative(cwd, resolved) };
    }
    case "startPreview": {
      const { path, port } = toolInputSchemas.startPreview.parse(input);
      if ((path === undefined) === (port === undefined)) {
        throw new Error("Provide exactly one of path (a folder of static files) or port (a running dev server)");
      }
      if (path !== undefined) {
        const { resolved } = resolveInsideCwd(path);
        await assertNoSymlinkEscape(resolved);
        if (!(await stat(resolved)).isDirectory()) throw new Error("path must be a folder");
        await requirePermission(authorize, { access: "publish", path: resolved });
        const { url, confirmed } = await previewManager.setTarget({ kind: "static", directory: resolved });
        return { url, confirmed, shared: relative(getLocalProjectDirectory(), resolved) || "." };
      }
      if (!(await isPortOpen(port!))) {
        throw new Error(`Nothing is listening on localhost:${port}. Start the dev server first, then call startPreview again.`);
      }
      await requirePermission(authorize, { access: "publish", path: `localhost:${port}` });
      const { url, confirmed } = await previewManager.setTarget({ kind: "port", port: port! });
      return { url, confirmed, shared: `localhost:${port}` };
    }
    case "stopPreview": {
      previewManager.clearTarget();
      return { stopped: true as const };
    }
    case "bash": {
      const { command, timeout = DEFAULT_TIMEOUT } = toolInputSchemas.bash.parse(input);
      const projectDirectory = resolveInsideCwd(".").resolved;
      await requirePermission(authorize, { access: "execute", path: projectDirectory });
      const proc = Bun.spawn(["bash", "-c", command], {
        cwd: projectDirectory,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, TERM: "dumb" },
      });
      const timer = setTimeout(() => proc.kill(), timeout);
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      const exitCode = await proc.exited;
      clearTimeout(timer);
      return {
        stdout: truncate(stdout, MAX_OUTPUT),
        stderr: truncate(stderr, MAX_OUTPUT),
        exitCode,
      };
    }
    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
};
