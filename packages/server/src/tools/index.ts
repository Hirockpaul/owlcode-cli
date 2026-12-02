import { tool, type ToolSet } from "ai";
import { getToolContracts, type ModeType } from "@owlcode/shared";
import { webToolContracts } from "./web";
import { serializeToolResult } from "../lib/tool-result";
import { composioGithubToolContracts } from "./composio-github";
import { createEmailTools, getSlashEmailTool, type EmailToolName } from "../modules/email/tools";
import { isEmailOwner } from "../modules/email/config";

type ExecuteClientTool = (params: {
  toolCallId: string;
  toolName: string;
  input: unknown;
  abortSignal?: AbortSignal;
}) => Promise<unknown>;

async function boundedToolExecution<T>(execution: Promise<T> | T) {
  const result = await execution;
  return serializeToolResult(result).value;
}

export function createTools(
  mode: ModeType,
  executeClientTool?: ExecuteClientTool,
  context?: { userId: string },
) {
  const contracts = getToolContracts(mode);

  const clientTools = executeClientTool ? Object.fromEntries(
    Object.entries(contracts).map(([toolName, contract]) => [
      toolName,
      tool({
        description: contract.description,
        inputSchema: contract.inputSchema,
        execute: (input, options) => boundedToolExecution(executeClientTool({
          toolCallId: options.toolCallId,
          toolName,
          input,
          abortSignal: options.abortSignal,
        })),
      }),
    ]),
  ) : {};

  const webTools = {
    searchWeb: tool({
      description: webToolContracts.searchWeb.description,
      inputSchema: webToolContracts.searchWeb.inputSchema,
      execute: (input, options) => boundedToolExecution(webToolContracts.searchWeb.execute(input, options.abortSignal)),
    }),
    openWebPage: tool({
      description: webToolContracts.openWebPage.description,
      inputSchema: webToolContracts.openWebPage.inputSchema,
      execute: (input, options) => boundedToolExecution(webToolContracts.openWebPage.execute(input, options.abortSignal)),
    }),
    extractWebContent: tool({
      description: webToolContracts.extractWebContent.description,
      inputSchema: webToolContracts.extractWebContent.inputSchema,
      execute: (input, options) => boundedToolExecution(webToolContracts.extractWebContent.execute(input, options.abortSignal)),
    }),
    findOnPage: tool({
      description: webToolContracts.findOnPage.description,
      inputSchema: webToolContracts.findOnPage.inputSchema,
      execute: (input) => boundedToolExecution(webToolContracts.findOnPage.execute(input)),
    }),
  };

  const composioTools: ToolSet = {};
  if (context) {
    composioTools.composio_github__search_issues = tool({
      description: composioGithubToolContracts.composio_github__search_issues.description,
      inputSchema: composioGithubToolContracts.composio_github__search_issues.inputSchema,
      execute: (input, options) => boundedToolExecution(
        composioGithubToolContracts.composio_github__search_issues.execute(
          context.userId,
          input,
          options.abortSignal,
        ),
      ),
    });
  }

  const emailTools = context && isEmailOwner(context.userId) ? createEmailTools(context.userId) : {};
  return { ...clientTools, ...webTools, ...composioTools, ...emailTools };
}

export function isClientTool(toolName: string, mode: ModeType) {
  return toolName in getToolContracts(mode);
}

const slashWebTools = {
  search: "searchWeb",
  open: "openWebPage",
  read: "extractWebContent",
  find: "findOnPage",
} as const;

export type WebToolName = (typeof slashWebTools)[keyof typeof slashWebTools];
export type ExplicitServerToolName = WebToolName | EmailToolName;

export function getSlashWebTool(content: string): WebToolName | undefined {
  const match = content.trim().match(/^\/(search|open|read|find)(?:\s+)(\S[\s\S]*)$/i);
  if (!match) return undefined;
  return slashWebTools[match[1]!.toLowerCase() as keyof typeof slashWebTools];
}

export function getExplicitServerTool(content: string, userId?: string): ExplicitServerToolName | undefined {
  return getSlashWebTool(content) ?? (isEmailOwner(userId) ? getSlashEmailTool(content) : undefined);
}
