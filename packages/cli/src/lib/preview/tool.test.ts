import { describe, expect, test } from "bun:test";
import { Mode } from "@owlcode/shared";
import { executeLocalTool } from "../local-tools";

const allow = async () => true;
const deny = async () => false;

describe("startPreview / stopPreview tools", () => {
  test("requires exactly one of path or port", async () => {
    await expect(executeLocalTool("startPreview", {}, Mode.BUILD, allow)).rejects.toThrow("exactly one");
    await expect(executeLocalTool("startPreview", { path: ".", port: 5173 }, Mode.BUILD, allow)).rejects.toThrow("exactly one");
  });

  test("rejects folders outside the project", async () => {
    await expect(executeLocalTool("startPreview", { path: "../../.." }, Mode.BUILD, allow)).rejects.toThrow("outside the project");
  });

  test("asks permission to publish a folder and respects a denial", async () => {
    const requests: unknown[] = [];
    await expect(executeLocalTool("startPreview", { path: "." }, Mode.BUILD, async (request) => {
      requests.push(request);
      return false;
    })).rejects.toThrow("Permission denied");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ access: "publish" });
  });

  test("refuses a port nobody is listening on, before asking permission", async () => {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
    const port = probe.port as number;
    probe.stop(true);
    let asked = false;
    await expect(executeLocalTool("startPreview", { port }, Mode.BUILD, async () => { asked = true; return true; }))
      .rejects.toThrow("Nothing is listening");
    expect(asked).toBe(false);
  });

  test("a denied port preview never reaches the manager", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
    try {
      await expect(executeLocalTool("startPreview", { port: server.port as number }, Mode.BUILD, deny)).rejects.toThrow("Permission denied");
    } finally {
      server.stop(true);
    }
  });

  test("preview tools are unavailable in PLAN mode", async () => {
    await expect(executeLocalTool("startPreview", { port: 5173 }, Mode.PLAN, allow)).rejects.toThrow("not available in PLAN mode");
  });

  test("stopPreview always succeeds", async () => {
    expect(await executeLocalTool("stopPreview", {}, Mode.BUILD, allow)).toEqual({ stopped: true });
  });
});
