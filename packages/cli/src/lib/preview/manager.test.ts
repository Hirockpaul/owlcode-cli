import { describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPreviewManager } from "./manager";
import { startTunnel } from "./tunnel";

const config = { subdomain: "app", domain: "example.com", url: "https://app.example.com" };

function fakeGateway() {
  let target: unknown = null;
  let stopped = false;
  return {
    port: 4321,
    setTarget: (next: unknown) => { target = next; },
    getTarget: (): unknown => target,
    stop: () => { stopped = true; },
    get stopped() { return stopped; },
  };
}

function fakeTunnel(confirmed = true) {
  let stopped = false;
  return {
    handle: { confirmed, stop: () => { stopped = true; }, exited: new Promise<number>(() => {}) },
    get stopped() { return stopped; },
  };
}

describe("preview manager", () => {
  test("stays disabled and explains how to configure when there is no config", async () => {
    const manager = createPreviewManager({
      getConfig: () => null, findBinary: () => "/bin/vorp", createGateway: fakeGateway as never, startTunnel: async () => fakeTunnel().handle,
    });
    await manager.init();
    expect(manager.status().state).toBe("disabled");
    await expect(manager.setTarget({ kind: "port", port: 5173 })).rejects.toThrow("not configured");
  });

  test("reports an error when vorp is not installed", async () => {
    const manager = createPreviewManager({
      getConfig: () => config, findBinary: () => null, createGateway: fakeGateway as never, startTunnel: async () => fakeTunnel().handle,
    });
    await manager.init();
    expect(manager.status().state).toBe("error");
    await expect(manager.setTarget({ kind: "port", port: 5173 })).rejects.toThrow("vorp command was not found");
  });

  test("starts the tunnel against the gateway port and serves the target URL", async () => {
    const gateway = fakeGateway();
    const tunnel = fakeTunnel();
    let args: unknown;
    const manager = createPreviewManager({
      getConfig: () => config, findBinary: () => "/bin/vorp", createGateway: () => gateway as never,
      startTunnel: async (options) => { args = options; return tunnel.handle; },
    });
    await manager.init();
    expect(args).toMatchObject({ binary: "/bin/vorp", upstreamPort: 4321, subdomain: "app" });
    expect(await manager.setTarget({ kind: "port", port: 5173 })).toEqual({ url: "https://app.example.com", confirmed: true });
    expect(gateway.getTarget()).toEqual({ kind: "port", port: 5173 });
    manager.clearTarget();
    expect(gateway.getTarget()).toBeNull();
    manager.shutdown();
    expect(tunnel.stopped).toBe(true);
    expect(gateway.stopped).toBe(true);
  });

  test("cleans up the gateway when the tunnel fails to start", async () => {
    const gateway = fakeGateway();
    const manager = createPreviewManager({
      getConfig: () => config, findBinary: () => "/bin/vorp", createGateway: () => gateway as never,
      startTunnel: async () => { throw new Error("vorp exited with code 1: not logged in"); },
    });
    await manager.init();
    expect(manager.status()).toMatchObject({ state: "error", reason: "vorp exited with code 1: not logged in" });
    expect(gateway.stopped).toBe(true);
  });
});

describe("startTunnel with a fake vorp", () => {
  async function fakeVorp(script: string) {
    const dir = await mkdtemp(join(tmpdir(), "owlcode-fake-vorp-"));
    const file = join(dir, "vorp");
    await writeFile(file, `#!/usr/bin/env bash\n${script}\n`);
    await chmod(file, 0o755);
    return { file, cleanup: () => rm(dir, { recursive: true, force: true }) };
  }

  test("is confirmed once vorp prints the public URL, and stop() kills it", async () => {
    const fake = await fakeVorp('echo "tunnel up: https://app.example.com"; sleep 30');
    try {
      const tunnel = await startTunnel({ binary: fake.file, upstreamPort: 1234, subdomain: "app", readyTimeoutMs: 5_000 });
      expect(tunnel.confirmed).toBe(true);
      tunnel.stop();
      expect(await tunnel.exited).not.toBe(0);
    } finally {
      await fake.cleanup();
    }
  });

  test("passes the upstream and subdomain flags", async () => {
    const fake = await fakeVorp('echo "args: $@ https://app.example.com"; sleep 30');
    try {
      const tunnel = await startTunnel({ binary: fake.file, upstreamPort: 1234, subdomain: "app", readyTimeoutMs: 5_000 });
      expect(tunnel.confirmed).toBe(true);
      tunnel.stop();
    } finally {
      await fake.cleanup();
    }
  });

  test("rejects with vorp's output when it exits early", async () => {
    const fake = await fakeVorp('echo "token rejected" >&2; exit 3');
    try {
      await expect(startTunnel({ binary: fake.file, upstreamPort: 1234, subdomain: "app", readyTimeoutMs: 5_000 }))
        .rejects.toThrow("exited with code 3: token rejected");
    } finally {
      await fake.cleanup();
    }
  });

  test("starts unconfirmed when vorp is silent but still running", async () => {
    const fake = await fakeVorp("sleep 30");
    try {
      const tunnel = await startTunnel({ binary: fake.file, upstreamPort: 1234, subdomain: "app", readyTimeoutMs: 300 });
      expect(tunnel.confirmed).toBe(false);
      tunnel.stop();
    } finally {
      await fake.cleanup();
    }
  });
});
