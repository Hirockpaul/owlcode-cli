import { createPreviewGateway, type PreviewGateway, type PreviewTarget } from "./gateway";
import { startTunnel, type TunnelHandle } from "./tunnel";
import type { PreviewConfig } from "./config";
import { getPreviewConfig } from "../env";

export type PreviewState = "disabled" | "starting" | "running" | "error";

type Dependencies = {
  getConfig: () => PreviewConfig | null;
  findBinary: () => string | null;
  createGateway: () => PreviewGateway;
  startTunnel: typeof startTunnel;
};

export function createPreviewManager(deps: Dependencies) {
  let state: PreviewState = "disabled";
  let reason = "Preview is not configured";
  let config: PreviewConfig | null = null;
  let gateway: PreviewGateway | null = null;
  let tunnel: TunnelHandle | null = null;
  let starting: Promise<void> | null = null;
  let exitHooksInstalled = false;

  function fail(message: string) {
    state = "error";
    reason = message;
  }

  function shutdown() {
    tunnel?.stop();
    tunnel = null;
    gateway?.stop();
    gateway = null;
    if (state === "running" || state === "starting") {
      state = "disabled";
      reason = "Preview stopped";
    }
  }

  function installExitHooks() {
    if (exitHooksInstalled) return;
    exitHooksInstalled = true;
    // Synchronous cleanup so the tunnel never outlives OwlCode.
    process.on("exit", shutdown);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(signal, () => {
        shutdown();
        process.exit(signal === "SIGINT" ? 130 : 143);
      });
    }
  }

  async function run() {
    config = deps.getConfig();
    if (!config) return; // stays disabled
    const binary = deps.findBinary();
    if (!binary) {
      fail("The vorp command was not found. Install vorp and run `vorp login <relay>` first.");
      return;
    }
    state = "starting";
    try {
      gateway = deps.createGateway();
      tunnel = await deps.startTunnel({ binary, upstreamPort: gateway.port, subdomain: config.subdomain });
      state = "running";
      reason = tunnel.confirmed ? "Tunnel is up" : "Tunnel started; connection not confirmed yet";
      void tunnel.exited.then((code) => {
        if (state === "running") fail(`The vorp tunnel stopped unexpectedly (exit code ${code})`);
      });
    } catch (error) {
      gateway?.stop();
      gateway = null;
      tunnel = null;
      fail(error instanceof Error ? error.message : String(error));
    }
  }

  return {
    /** Starts the gateway and tunnel once. Never throws; failures show up in status(). */
    init(): Promise<void> {
      installExitHooks();
      starting ??= run();
      return starting;
    },
    async setTarget(target: PreviewTarget) {
      await starting;
      if (state === "disabled") {
        throw new Error(
          'Preview is not configured. Set "preview": {"subdomain": "<name>", "domain": "<your domain>"} in ~/.owlcode/config.json, then restart OwlCode.',
        );
      }
      if (state === "error" || !gateway || !config) throw new Error(`Preview is unavailable: ${reason}`);
      gateway.setTarget(target);
      return { url: config.url, confirmed: tunnel?.confirmed ?? false };
    },
    clearTarget() {
      gateway?.setTarget(null);
    },
    status() {
      return { state, reason, url: config?.url ?? null, target: gateway?.getTarget() ?? null };
    },
    shutdown,
  };
}

export const previewManager = createPreviewManager({
  getConfig: getPreviewConfig,
  findBinary: () => Bun.which("vorp"),
  createGateway: createPreviewGateway,
  startTunnel,
});
