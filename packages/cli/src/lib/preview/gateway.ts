import { realpath, stat } from "node:fs/promises";
import { relative, resolve, isAbsolute } from "node:path";

export type PreviewTarget =
  | { kind: "static"; directory: string }
  | { kind: "port"; port: number };

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
]);

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

function text(status: number, body: string) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS },
  });
}

function isInside(root: string, candidate: string) {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function serveStatic(request: Request, directory: string) {
  if (request.method !== "GET" && request.method !== "HEAD") return text(405, "Method not allowed");

  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(request.url).pathname);
  } catch {
    return text(400, "Bad request");
  }
  // Never serve dotfiles (.env, .git, ...) or anything containing a NUL byte.
  if (pathname.includes("\0") || pathname.split("/").some((segment) => segment.startsWith("."))) {
    return text(404, "Not found");
  }

  try {
    const root = await realpath(directory);
    let candidate = resolve(root, `.${pathname}`);
    if (!isInside(root, candidate)) return text(404, "Not found");
    if ((await stat(candidate)).isDirectory()) candidate = resolve(candidate, "index.html");
    // Resolve symlinks so a link inside the folder cannot point outside it.
    const real = await realpath(candidate);
    if (!isInside(root, real) || !(await stat(real)).isFile()) return text(404, "Not found");
    return new Response(request.method === "HEAD" ? null : Bun.file(real), { headers: SECURITY_HEADERS });
  } catch {
    return text(404, "Not found");
  }
}

async function proxyToPort(request: Request, port: number) {
  if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
    return text(501, "WebSocket connections are not supported through previews yet");
  }
  const incoming = new URL(request.url);
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!HOP_BY_HOP.has(name.toLowerCase()) && name.toLowerCase() !== "host") headers.set(name, value);
  }
  // Present the request as local so dev servers (Vite, webpack) do not reject the
  // public hostname with their "blocked host" protection.
  headers.set("host", `localhost:${port}`);
  headers.set("accept-encoding", "identity");

  try {
    const upstream = await fetch(`http://127.0.0.1:${port}${incoming.pathname}${incoming.search}`, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      redirect: "manual",
    });
    const responseHeaders = new Headers();
    for (const [name, value] of upstream.headers) {
      const lower = name.toLowerCase();
      if (!HOP_BY_HOP.has(lower) && lower !== "content-encoding" && lower !== "content-length") {
        responseHeaders.set(name, value);
      }
    }
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders });
  } catch {
    return text(502, `Nothing is answering on localhost:${port}. Is the dev server still running?`);
  }
}

/**
 * Local-only HTTP server that the public tunnel points at. It serves exactly one
 * target at a time (a folder of static files, or a local port) and nothing else.
 */
export function createPreviewGateway() {
  let target: PreviewTarget | null = null;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (!target) return text(503, "No preview is active. Ask OwlCode to start one.");
      return target.kind === "static" ? serveStatic(request, target.directory) : proxyToPort(request, target.port);
    },
  });
  return {
    port: server.port as number,
    setTarget(next: PreviewTarget | null) { target = next; },
    getTarget() { return target; },
    stop() { server.stop(true); },
  };
}

export type PreviewGateway = ReturnType<typeof createPreviewGateway>;
