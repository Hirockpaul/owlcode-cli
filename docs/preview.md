# Public previews with vorp

OwlCode can publish a page the agent builds at your own domain instead of
`localhost`, for example `https://app.example.com`, using a [vorp](https://github.com/themid6t/vorp)
tunnel. The tunnel starts when OwlCode starts and stops when it exits.

## One-time setup

1. Run a vorp relay and log in on this machine (`vorp login vorp.example.com`).
   OwlCode never sees or stores the vorp token; the agent reads its own saved login.
2. Reserve a name in the vorp dashboard under **Subdomains** (for example `app`).
3. Tell OwlCode which name to use in `~/.owlcode/config.json`:

   ```json
   { "preview": { "subdomain": "app", "domain": "example.com" } }
   ```

   or with environment variables `OWLCODE_PREVIEW_SUBDOMAIN` and
   `OWLCODE_PREVIEW_DOMAIN`. Without this the feature stays off.

## How it works

```
browser → https://app.example.com → vorp relay → vorp (this PC) → preview gateway (127.0.0.1) → your files / dev server
```

On start OwlCode launches a small local **preview gateway** and `vorp --upstream
http://127.0.0.1:<gateway-port> --subdomain app`. The gateway serves one target at a
time and returns 503 until the agent publishes something.

The agent has two BUILD-mode tools:

- `startPreview { path }` publishes a project folder of static files (needs `index.html`).
- `startPreview { port }` publishes a dev server that is already running (for example Vite on 5173).
- `stopPreview` stops publishing. Closing OwlCode stops the tunnel.

Starting a preview always asks for permission first and names the folder or port.

## Safety

A preview URL is **public**: anyone who has it can open the page while OwlCode runs.

- The static server refuses dotfiles (`.env`, `.git`), path traversal and symlinks that
  leave the published folder, and serves only GET and HEAD.
- For a port preview the gateway sets `Host: localhost:<port>`, so Vite and webpack
  "blocked host" protection does not reject your domain.
- Only publish folders without secrets, and stop the preview when you are done.

## Limits

- One active preview at a time (the latest wins).
- WebSocket connections (including some hot-reload channels) are not proxied; pages
  still load, but live reload may not work through the public URL.
- If the OwlCode process is killed abruptly (`kill -9`) the `vorp` child can be left
  running; stop it with your process manager.
