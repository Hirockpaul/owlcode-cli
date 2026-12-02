import type { ModeType } from "@owlcode/shared";
import { createClientToolRun } from "../../lib/client-tool-bridge";
import { createTools, getExplicitServerTool, isClientTool } from "../../tools";

export function createToolCoordinator(params: {
  mode: ModeType;
  userId: string;
  sessionId: string;
  clientToolsEnabled: boolean;
  currentRequest: string;
}) {
  const clientRun = params.clientToolsEnabled
    ? createClientToolRun(params.userId, params.sessionId)
    : null;
  const tools = createTools(params.mode, clientRun
    ? ({ toolCallId, abortSignal }) => clientRun.waitForResult(toolCallId, abortSignal)
    : undefined, { userId: params.userId });
  return {
    tools,
    clientRun,
    explicitWebTool: getExplicitServerTool(params.currentRequest, params.userId),
    isClientTool: (toolName: string) => isClientTool(toolName, params.mode),
    close: () => clientRun?.close(),
  };
}
