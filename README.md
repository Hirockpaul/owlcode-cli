# OwlCode

## [Install OwlCode](https://owlcode-installation.vercel.app/)

Visit the installation website for setup instructions and downloads.

A powerful terminal-based AI coding assistant with support for multiple AI models and two distinct working modes: **Plan** (read-only analysis) and **Build** (full implementation with file editing and shell execution).

## Features

- **Dual-Mode Operation**
  - **PLAN Mode**: Read-only codebase analysis, architecture planning, and code review
  - **BUILD Mode**: Full implementation with file modifications, bash execution, and developer tools

- **Multi-Model Support**
  - Google AI (Gemini)
  - Groq AI
  - NVIDIA NIM (Nemotron 3 Ultra)
  - Extensible architecture for additional providers

- **Rich Terminal UI**
  - OpenTUI-based responsive interface
  - Session management and history
  - Command palette
  - Theme customization

- **Web Tools**
  - `/search`, `/open`, `/read` and `/find` slash commands search the web, open pages, extract content and find text on a page

- **Public previews**
  - Publish a page the agent builds at your own domain through a vorp tunnel that starts and stops with OwlCode (see [docs/preview.md](docs/preview.md))

- **Integrations**
  - GitHub through Composio (see [docs/composio-github.md](docs/composio-github.md))
  - Zoye email agent with human-approved drafts and Resend sending; off by default (see [docs/zoye-email.md](docs/zoye-email.md))

- **Developer Tools**
  - File operations (read/write)
  - Directory traversal
  - Pattern-based search (glob)
  - Content search (grep)
  - Bash command execution

- **Enterprise Features**
  - Clerk OAuth authentication
  - Polar credit-based billing
  - Session persistence
  - Error tracking with Sentry

## Prerequisites

- **Bun** v1.2+ — JavaScript runtime and package manager
- **PostgreSQL** — Database backend
- **Clerk** account — Authentication provider
- **Polar** account — Billing and subscription management
- **API Keys** — Google, Groq, and/or NVIDIA AI provider keys

## Installation


1. **Install dependencies**
   ```bash
   bun install
   ```

### Update an installed CLI

```bash
owlcode update
```

The updater installs the latest signed release and preserves the user's OwlCode
configuration and authentication data.

2. **Initialize the database**
   ```bash
   bun run --cwd packages/database db:generate
   bun run --cwd packages/database db:migrate   # applies the committed migrations
   ```

## Environment Variables

Configuration is separated by runtime. Copy the relevant example files for local development:

```bash
cp packages/cli/.env.example packages/cli/.env
cp packages/server/.env.example .env
```

`bun run dev:server` and the Prisma scripts read the server settings from the
repository root `.env`. A `packages/server/.env` file is still read by Prisma as
an optional override.

The CLI file contains only public client configuration, including
`OWLCODE_API_URL`. The server file contains database, AI provider, Clerk,
Polar, and server runtime configuration. Never place server secrets in the CLI
environment.

On first start, an installed CLI fetches public production settings from the
release bucket and caches them in `~/.owlcode/config.json`. This includes the
API URL and Clerk OAuth client settings; users do not need a local `.env`.
The access token created by `/login` is stored separately in
`~/.owlcode/auth.json` with owner-only permissions.

For development, self-hosting, or an override, set `OWLCODE_API_URL`,
`CLERK_FRONTEND_API`, `CLERK_OAUTH_CLIENT_ID`, and optionally
`OWLCODE_CONFIG_URL`; or create `~/.owlcode/config.json`:

```json
{
  "apiUrl": "https://api.yourdomain.com",
  "clerk": {
    "frontendApi": "https://your-instance.clerk.accounts.dev",
    "oauthClientId": "your-public-oauth-client-id"
  }
}
```

Never add `CLERK_SECRET_KEY` to this file or any CLI configuration. It belongs
only on the OwlCode server.

Before publishing a release, set these public GitHub Actions variables:
`OWLCODE_PUBLIC_API_URL`, `CLERK_FRONTEND_API`, and
`CLERK_OAUTH_CLIENT_ID`. Set the same values as environment variables on the
API deployment to serve `/.well-known/owlcode.json` for self-hosted clients.

## Development

### Start the API Server

```bash
bun run dev:server
```

### Start the CLI

```bash
bun run dev:cli
```

### Start CLI with Hot-Reload

```bash
bun run dev
```

### Run Checks

```bash
bun run typecheck   # tsc --noEmit in every package
bun run test        # server and CLI tests
```

Server tests need no real credentials: `packages/server/test-setup.ts` supplies
placeholder environment values. The same two commands run in CI
(`.github/workflows/ci.yml`) on every pull request and push to `main`.

## Project Structure

```
owlcode/
├── packages/
│   ├── cli/              # Terminal UI (React + OpenTUI)
│   ├── server/           # Backend API (Hono)
│   ├── database/         # Database & ORM (Prisma)
│   └── shared/           # Shared types & utilities
├── Dockerfile            # Production container
├── package.json          # Root workspace config
└── tsconfig.base.json    # Shared TypeScript config
```

## Authentication

OwlCode uses **Clerk OAuth** for authentication. To set up:

1. Create a Clerk account at [clerk.com](https://clerk.com)
2. Add this redirect URI to your Clerk dashboard:
   ```
   http://localhost:3000/auth/callback
   ```
3. Add the public Clerk frontend API and OAuth client ID to `packages/cli/.env`,
   and add the Clerk server keys to `packages/server/.env`.

## Billing

OwlCode meters AI usage with **Polar credits**. Each API call consumes credits from the user's account.
New Clerk users receive a one-time 100-credit ($1) signup bonus through the
verified `/webhooks/clerk` endpoint. Configure a `user.created` Clerk webhook
to `https://your-api-domain/webhooks/clerk` and set its signing secret as
`CLERK_WEBHOOK_SIGNING_SECRET` on the API server.

### Configure Your Polar Meter

| Setting | Value |
|---------|-------|
| Meter Name | `owlcode_credits` |
| Event Name | `owlcode-usage` |
| Aggregation | Sum |
| Metadata Key | `credits` |

## Scripts

| Command | Description |
|---------|-------------|
| `bun run dev` | Start CLI with hot-reload |
| `bun run dev:cli` | Start CLI development server |
| `bun run dev:server` | Start API server with hot-reload |
| `bun run typecheck` | Type-check every package |
| `bun run test` | Run server and CLI tests |
| `bun run build:cli` | Build the CLI executable |
| `bun run link:cli` | Build and link CLI executable |
| `bun run --cwd packages/database db:migrate` | Apply committed Prisma migrations (`migrate deploy`) |
| `bun run --cwd packages/database db:push` | Sync Prisma schema to the database without migrations (development only) |
| `bun run --cwd packages/database db:generate` | Generate Prisma client |

## Building for Production

### Build the CLI

```bash
bun run build:cli
```

### Build the Server

```bash
cd packages/server && bun run build
```

## Deployment

The project includes a Dockerfile optimized for production deployment:

```bash
docker build -t owlcode:latest .
docker run -e DATABASE_URL=<url> -e CLERK_SECRET_KEY=<key> ... -p 3000:3000 owlcode:latest
```

**Required environment variables at runtime:**
- `DATABASE_URL`
- `CLERK_SECRET_KEY`
- `CLERK_PUBLISHABLE_KEY`
- `CLERK_FRONTEND_API` (public; used in the CLI bootstrap document)
- `CLERK_OAUTH_CLIENT_ID` (public; used in the CLI bootstrap document)
- `CLERK_WEBHOOK_SIGNING_SECRET`
- `OWLCODE_PUBLIC_API_URL` (the public HTTPS URL of this API)
- `GOOGLE_GENERATIVE_AI_API_KEY`
- `GROQ_API_KEY`
- `NVIDIA_API_KEY` (server-only; required for NVIDIA Nemotron 3 Ultra)
- `POLAR_ACCESS_TOKEN`
- `PORT`

Optional resource-control variables (defaults shown):

- `OWLCODE_MAX_PROMPT_CHARACTERS=50000`
- `OWLCODE_MAX_REQUEST_BYTES=1048576`
- `OWLCODE_MAX_TOOL_RESULT_BYTES=1048576`
- `OWLCODE_MAX_TOOL_CONTEXT_CHARACTERS=64000`
- `OWLCODE_AUTH_REQUESTS_PER_MINUTE=30`
- `OWLCODE_IP_REQUESTS_PER_MINUTE=60`
- `OWLCODE_MAX_GENERATIONS_PER_USER=2`
- `OWLCODE_MAX_GENERATIONS_PER_SESSION=1`
- `OWLCODE_GENERATION_TIMEOUT_MS=600000`
- `OWLCODE_MAX_GENERATED_CHARACTERS=1000000`
- `OWLCODE_RESERVED_OUTPUT_TOKENS=24576`
- `OWLCODE_CONTEXT_SAFETY_MARGIN_TOKENS=4096`
- `OWLCODE_TRUST_PROXY=1` only when requests arrive through a trusted proxy that replaces forwarding headers

Rate and concurrency counters are process-local. The documented single-container deployment is covered; multi-replica deployments must replace the in-memory stores with a shared coordinator before scaling out.

## Technology Stack

- **Runtime**: Bun
- **Language**: TypeScript
- **Frontend**: React 19, OpenTUI
- **Backend**: Hono
- **Database**: Prisma + PostgreSQL
- **AI SDK**: Vercel AI
- **Auth**: Clerk
- **Billing**: Polar
- **Monitoring**: Sentry
