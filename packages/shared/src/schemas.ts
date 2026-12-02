import { z } from "zod";

export const MAX_PROMPT_CHARACTERS = 50_000;
export const MAX_SERIALIZED_TOOL_RESULT_BYTES = 1_048_576;

export const Mode = {
  BUILD: "BUILD",
  PLAN: "PLAN",
} as const;

export const modeSchema = z.enum([Mode.BUILD, Mode.PLAN]);

export type ModeType = (typeof Mode)[keyof typeof Mode];

export const toolcallArgsSchema = z.record(z.string(), z.unknown());

export const messagePartSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("reasoning"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("tool-call"),
    id: z.string(),
    name: z.string(),
    args: toolcallArgsSchema,
    result: z.string().optional(),
  }),
]);

export const messagePartsSchema = z.array(messagePartSchema);

export type MessagePart = z.infer<typeof messagePartSchema>;

export const chatStreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("reasoning-data"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("text-delta"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("tool-call"),
    runId: z.string().optional(),
    toolCallId: z.string(),
    toolName: z.string(),
    args: toolcallArgsSchema,
    execution: z.enum(["client", "server"]).default("client"),
  }),
  z.object({
    type: z.literal("tool-result"),
    toolCallId: z.string(),
    result: z.string(),
  }),
  z.object({
    type: z.literal("done"),
    messageId: z.string(),
    durationMs: z.number(),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
  }),
]);

export const clientToolResultSchema = z.object({
  runId: z.string(),
  toolCallId: z.string(),
  result: z.unknown(),
}).superRefine((value, context) => {
  try {
    const serialized = typeof value.result === "string" ? value.result : JSON.stringify(value.result);
    if (typeof serialized !== "string") throw new Error("not serializable");
    if (new TextEncoder().encode(serialized).byteLength > MAX_SERIALIZED_TOOL_RESULT_BYTES) {
      context.addIssue({ code: "custom", path: ["result"], message: "Tool result exceeds the 1 MiB limit" });
    }
  } catch {
    context.addIssue({ code: "custom", path: ["result"], message: "Tool result must be JSON-serializable" });
  }
});

export type ChatStreamEvent = z.infer<typeof chatStreamEventSchema>;
export type ClientToolResult = z.infer<typeof clientToolResultSchema>;

export const toolInputSchemas = {
  mcp_test__read_file: z.object({
    path: z.string().min(1).describe("Relative path inside the isolated MCP test directory"),
  }).strict(),
  readFile: z.object({
    path: z.string().describe("Relative path to the file to read"),
  }),
  listDirectory: z.object({
    path: z.string().default(".").describe("Relative directory path to list"),
  }),
  glob: z.object({
    pattern: z.string().describe("Glob pattern to match files"),
    path: z.string().default(".").describe("Directory to search from"),
  }),
  grep: z.object({
    pattern: z.string().describe("Regex pattern to search for"),
    path: z.string().default(".").describe("Directory to search from"),
    include: z.string().optional().describe("Optional glob for files to include"),
  }),
  writeFile: z.object({
    path: z.string().describe("Relative path to write"),
    content: z.string().describe("File contents"),
  }),
  editFile: z.object({
    path: z.string().describe("Relative path to edit"),
    oldString: z.string().describe("Exact text to replace; must be unique"),
    newString: z.string().describe("Replacement text"),
  }),
  startPreview: z.object({
    path: z.string().optional().describe("Project-relative folder of static files (with index.html) to publish"),
    port: z.number().int().min(1024).max(65535).optional().describe("Local port of a dev server that is already running"),
  }),
  stopPreview: z.object({}),
  bash: z.object({
    command: z.string().describe("Shell command to run"),
    description: z.string().optional().describe("Short description of the command"),
    timeout: z.number().optional().describe("Timeout in milliseconds"),
  }),
} as const;

export const readOnlyToolContracts = {
  mcp_test__read_file: {
    description: "Read a file from OwlCode's isolated, read-only MCP test directory.",
    inputSchema: toolInputSchemas.mcp_test__read_file,
  },
  readFile: {
    description: "Read a file from the current project directory.",
    inputSchema: toolInputSchemas.readFile,
  },
  listDirectory: {
    description: "List entries in a directory under the current project directory.",
    inputSchema: toolInputSchemas.listDirectory,
  },
  glob: {
    description: "Find files matching a glob pattern under the current project directory.",
    inputSchema: toolInputSchemas.glob,
  },
  grep: {
    description:
      "Search file contents with a regular expression under the current project directory.",
    inputSchema: toolInputSchemas.grep,
  },
} as const;

export const buildToolContracts = {
  ...readOnlyToolContracts,
  writeFile: {
    description: "Create or overwrite a file under the current project directory.",
    inputSchema: toolInputSchemas.writeFile,
  },
  editFile: {
    description: "Replace exact text in a file under the current project directory.",
    inputSchema: toolInputSchemas.editFile,
  },
  bash: {
    description: "Run a shell command in the current project directory.",
    inputSchema: toolInputSchemas.bash,
  },
  startPreview: {
    description:
      "Publish a folder of static files (path) or an already-running local dev server (port) at the user's public preview URL and return that URL. Provide exactly one of path or port. The user is asked for permission first.",
    inputSchema: toolInputSchemas.startPreview,
  },
  stopPreview: {
    description: "Stop publishing the current preview.",
    inputSchema: toolInputSchemas.stopPreview,
  },
} as const;

export type ToolContracts = typeof buildToolContracts;

export function getToolContracts(mode: ModeType) {
  return mode === Mode.PLAN 
    ? readOnlyToolContracts 
    : buildToolContracts;
};
