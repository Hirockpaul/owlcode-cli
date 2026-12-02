import type { Context } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import type { ChatStreamEvent } from "@owlcode/shared";
import { getErrorMessage } from "../../lib/error-message";

export const SSE_KEEPALIVE = ": keepalive\n\n";
export const SSE_KEEPALIVE_INTERVAL_MS = 15_000;

export type ChatEventStream = {
  readonly aborted: boolean;
  writeSSE(input: { event: string; data: string }): Promise<unknown>;
};

type StreamChatOptions = {
  abortController: AbortController;
  release: () => Promise<void>;
  run: (stream: ChatEventStream) => Promise<void>;
  keepaliveIntervalMs?: number;
};

class TerminalEventStream implements ChatEventStream {
  private terminal = false;

  constructor(private readonly stream: SSEStreamingApi) {}

  get aborted() {
    return this.stream.aborted;
  }

  async writeSSE(input: { event: string; data: string }) {
    if (this.terminal) return;
    if (input.event === "done" || input.event === "error") this.terminal = true;
    await this.stream.writeSSE(input);
  }
}

export async function streamChat(c: Context, options: StreamChatOptions): Promise<Response> {
  let released = false;
  let managedStream: TerminalEventStream | undefined;
  const release = async () => {
    if (released) return;
    released = true;
    await options.release();
  };

  try {
    return streamSSE(c, async (stream) => {
      managedStream = new TerminalEventStream(stream);
      stream.onAbort(() => options.abortController.abort());
      // Proxies close connections that stay silent (e.g. while the model writes a long tool
      // call). An SSE comment line keeps the connection active; clients ignore it.
      const keepalive = setInterval(() => {
        if (!stream.aborted) void stream.write(SSE_KEEPALIVE).catch(() => undefined);
      }, options.keepaliveIntervalMs ?? SSE_KEEPALIVE_INTERVAL_MS);
      try {
        await options.run(managedStream);
      } catch (error) {
        const payload: ChatStreamEvent = { type: "error", message: getErrorMessage(error) };
        await managedStream.writeSSE({ event: "error", data: JSON.stringify(payload) });
      } finally {
        clearInterval(keepalive);
        await release();
      }
    });
  } catch (error) {
    await release();
    throw error;
  }
}
