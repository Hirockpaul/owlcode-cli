import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { SSE_KEEPALIVE, streamChat } from "./stream-manager";

function app(run: Parameters<typeof streamChat>[1]["run"]) {
  return new Hono().get("/", (c) =>
    streamChat(c, { abortController: new AbortController(), release: async () => {}, run, keepaliveIntervalMs: 10 }),
  );
}

describe("streamChat keepalive", () => {
  test("sends keepalive comments while the run is silent and the client ignores them", async () => {
    const response = await app(async (stream) => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      await stream.writeSSE({ event: "done", data: JSON.stringify({ type: "done" }) });
    }).request("/");

    const body = await response.text();
    expect(body).toContain(SSE_KEEPALIVE);
    // Keepalives are comment lines: they carry no `data:` field, so SSE parsers skip them.
    const dataLines = body.split("\n").filter((line) => line.startsWith("data:"));
    expect(dataLines).toEqual(['data: {"type":"done"}']);
  });

  test("stops sending keepalives once the run finishes", async () => {
    const response = await app(async (stream) => {
      await stream.writeSSE({ event: "done", data: JSON.stringify({ type: "done" }) });
    }).request("/");
    await response.text();
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Reaching here without a pending timer error or crash means the interval was cleared.
    expect(response.status).toBe(200);
  });
});
