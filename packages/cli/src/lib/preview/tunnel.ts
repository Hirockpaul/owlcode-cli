export type TunnelHandle = {
  /** True when vorp printed the public URL; false when we only waited it out. */
  confirmed: boolean;
  stop(): void;
  exited: Promise<number>;
};

async function pump(stream: ReadableStream<Uint8Array> | null | undefined, onText: (chunk: string) => void) {
  if (!stream) return;
  const decoder = new TextDecoder();
  try {
    for await (const chunk of stream) onText(decoder.decode(chunk, { stream: true }));
  } catch {
    // The process was killed; nothing left to read.
  }
}

/**
 * Starts `vorp` as a child process that tunnels `upstreamPort` to
 * `<subdomain>.<domain>`. Authentication comes from the login vorp already saved
 * (`vorp login`); OwlCode never sees or stores the token.
 */
export async function startTunnel(options: {
  binary: string;
  upstreamPort: number;
  subdomain: string;
  readyTimeoutMs?: number;
}): Promise<TunnelHandle> {
  const proc = Bun.spawn(
    [options.binary, "--upstream", `http://127.0.0.1:${options.upstreamPort}`, "--subdomain", options.subdomain],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: process.env },
  );

  let output = "";
  let onOutput: () => void = () => {};
  const append = (chunk: string) => {
    output = (output + chunk).slice(-4_000);
    onOutput();
  };
  const pumps = Promise.all([pump(proc.stdout, append), pump(proc.stderr, append)]);

  const readyPattern = new RegExp(`https://${options.subdomain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`, "i");

  const outcome = await new Promise<"ready" | "timeout" | { exited: number }>((resolveOutcome) => {
    const timer = setTimeout(() => resolveOutcome("timeout"), options.readyTimeoutMs ?? 15_000);
    onOutput = () => {
      if (readyPattern.test(output)) {
        clearTimeout(timer);
        resolveOutcome("ready");
      }
    };
    void proc.exited.then((code) => {
      clearTimeout(timer);
      resolveOutcome({ exited: code });
    });
  });

  if (typeof outcome === "object") {
    // The process can exit before its last output has been read; drain it first
    // so the error message carries vorp's own explanation.
    await Promise.race([pumps, new Promise((resolveDrain) => setTimeout(resolveDrain, 1_000))]);
    const detail = output.trim().split("\n").slice(-3).join(" | ") || "no output";
    throw new Error(`vorp exited with code ${outcome.exited}: ${detail}`);
  }

  return {
    confirmed: outcome === "ready",
    stop: () => { try { proc.kill(); } catch { /* already exited */ } },
    exited: proc.exited,
  };
}
