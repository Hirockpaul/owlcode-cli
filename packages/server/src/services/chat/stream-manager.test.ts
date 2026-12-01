import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { streamChat } from "./stream-manager";

describe("chat stream lifecycle", () => {
  test("emits at most one terminal event and releases once", async () => {
    let releases = 0;
    const app = new Hono().get("/", (c) => streamChat(c, {
      abortController: new AbortController(),
      release: async () => { releases += 1; },
      run: async (stream) => {
        await stream.writeSSE({ event: "text-delta", data: JSON.stringify({ type: "text-delta", text: "ok" }) });
        await stream.writeSSE({ event: "done", data: JSON.stringify({ type: "done", messageId: "m1" }) });
        await stream.writeSSE({ event: "error", data: JSON.stringify({ type: "error", message: "late" }) });
        await stream.writeSSE({ event: "done", data: JSON.stringify({ type: "done", messageId: "m2" }) });
      },
    }));

    const response = await app.request("/");
    const body = await response.text();
    expect(body.match(/^event: done$/gm)).toHaveLength(1);
    expect(body.match(/^event: error$/gm)).toBeNull();
    expect(releases).toBe(1);
  });

  test("maps an orchestration failure to one error event and releases once", async () => {
    let releases = 0;
    const app = new Hono().get("/", (c) => streamChat(c, {
      abortController: new AbortController(),
      release: async () => { releases += 1; },
      run: async () => { throw new Error("provider failed"); },
    }));

    const response = await app.request("/");
    const body = await response.text();
    expect(body.match(/^event: error$/gm)).toHaveLength(1);
    expect(body).toContain("provider failed");
    expect(releases).toBe(1);
  });
});
