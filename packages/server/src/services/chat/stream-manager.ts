import type { Context } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import type { ChatStreamEvent } from "@owlcode/shared";
import { getErrorMessage } from "../../lib/error-message";

export type ChatEventStream = {
  readonly aborted: boolean;
  writeSSE(input: { event: string; data: string }): Promise<unknown>;
};

type StreamChatOptions = {
  abortController: AbortController;
  release: () => Promise<void>;
  run: (stream: ChatEventStream) => Promise<void>;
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
      try {
        await options.run(managedStream);
      } catch (error) {
        const payload: ChatStreamEvent = { type: "error", message: getErrorMessage(error) };
        await managedStream.writeSSE({ event: "error", data: JSON.stringify(payload) });
      } finally {
        await release();
      }
    });
  } catch (error) {
    await release();
    throw error;
  }
}
