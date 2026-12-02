import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPreviewGateway } from "./gateway";

let root: string;
let outside: string;
const gateway = createPreviewGateway();
const get = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${gateway.port}${path}`, init);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "owlcode-preview-"));
  outside = await mkdtemp(join(tmpdir(), "owlcode-preview-outside-"));
  await mkdir(join(root, "site", "docs"), { recursive: true });
  await writeFile(join(root, "site", "index.html"), "<h1>home</h1>");
  await writeFile(join(root, "site", "docs", "index.html"), "<h1>docs</h1>");
  await writeFile(join(root, "site", "style.css"), "body{}");
  await writeFile(join(root, "site", ".env"), "SECRET=1");
  await writeFile(join(root, ".env"), "TOP_SECRET=1");
  await writeFile(join(outside, "secret.txt"), "outside");
  await symlink(join(outside, "secret.txt"), join(root, "site", "link.txt"));
});

afterAll(async () => {
  gateway.stop();
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe("preview gateway (static)", () => {
  test("returns 503 when no preview is active", async () => {
    gateway.setTarget(null);
    expect((await get("/")).status).toBe(503);
  });

  test("serves index.html, nested index and assets with a content type", async () => {
    gateway.setTarget({ kind: "static", directory: join(root, "site") });
    expect(await (await get("/")).text()).toBe("<h1>home</h1>");
    expect(await (await get("/docs/")).text()).toBe("<h1>docs</h1>");
    const css = await get("/style.css");
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(css.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("serves a folder whose own path contains a dot directory (.owlcode/previews/x)", async () => {
    const hidden = join(root, ".owlcode", "previews", "topic");
    await mkdir(hidden, { recursive: true });
    await writeFile(join(hidden, "index.html"), "<h1>generated</h1>");
    gateway.setTarget({ kind: "static", directory: hidden });
    expect(await (await get("/")).text()).toBe("<h1>generated</h1>");
    gateway.setTarget({ kind: "static", directory: join(root, "site") });
  });

  test("never serves dotfiles", async () => {
    expect((await get("/.env")).status).toBe(404);
    expect((await get("/%2eenv")).status).toBe(404);
  });

  test("blocks traversal and symlinks that point outside the folder", async () => {
    expect((await get("/../.env")).status).toBe(404);
    expect((await get("/%2e%2e/.env")).status).toBe(404);
    expect((await get("/link.txt")).status).toBe(404);
  });

  test("404 for missing files and folders without index.html", async () => {
    expect((await get("/nope.html")).status).toBe(404);
    await mkdir(join(root, "site", "empty"), { recursive: true });
    expect((await get("/empty/")).status).toBe(404);
  });

  test("rejects non-GET methods", async () => {
    expect((await get("/", { method: "POST", body: "x" })).status).toBe(405);
  });
});

describe("preview gateway (port proxy)", () => {
  test("forwards to the local port and rewrites Host to localhost", async () => {
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        return new Response(JSON.stringify({ host: request.headers.get("host"), path: new URL(request.url).pathname + new URL(request.url).search, body: await request.text() }), {
          status: 201, headers: { "Content-Type": "application/json", "X-Test": "yes" },
        });
      },
    });
    try {
      gateway.setTarget({ kind: "port", port: upstream.port as number });
      const response = await get("/api/x?y=1", { method: "POST", body: "payload", headers: { Host: "app.example.com" } });
      expect(response.status).toBe(201);
      expect(response.headers.get("x-test")).toBe("yes");
      expect(await response.json()).toEqual({ host: `localhost:${upstream.port}`, path: "/api/x?y=1", body: "payload" });
    } finally {
      upstream.stop(true);
    }
  });

  test("returns 502 when nothing is listening", async () => {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
    const port = probe.port as number;
    probe.stop(true);
    gateway.setTarget({ kind: "port", port });
    expect((await get("/")).status).toBe(502);
  });

  test("does not proxy WebSocket upgrades", async () => {
    gateway.setTarget({ kind: "port", port: 65000 });
    expect((await get("/", { headers: { Upgrade: "websocket", Connection: "Upgrade" } })).status).toBe(501);
  });
});
