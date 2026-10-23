# Composio GitHub integration

Milestone 2 exposes one fixed read-only model tool: `composio_github__search_issues`.
It maps only to Composio's `GITHUB_SEARCH_ISSUES` action. Tool discovery, arbitrary
action names, proxy execution, sandbox execution, and write actions are not exposed.

## Server configuration

Set these only in the OwlCode server environment:

- `COMPOSIO_API_KEY`: Composio project API key.
- `COMPOSIO_GITHUB_AUTH_CONFIG_ID`: GitHub OAuth auth-config ID from the same
  Composio project.
- `COMPOSIO_GITHUB_TOOLKIT_VERSION`: reviewed, pinned GitHub toolkit version.
- `OWLCODE_PUBLIC_API_URL`: the public HTTPS origin used to construct the Clerk
  browser callback URL.
- A public HTTPS project callback-verifier URL configured in Composio as
  `<OWLCODE_PUBLIC_API_URL>/oauth/composio/github/verifier`. The server never
  accepts a callback URL from request input. A per-link `callbackUrl` is not used
  when project callback identity verification is enabled.

Do not put these values in the CLI, public bootstrap document, model context, or
logs. GitHub access and refresh tokens are stored and refreshed by Composio, not
OwlCode. No database column is required: the authenticated Clerk user ID is used
as the Composio external user ID.

## Account lifecycle

Management endpoints require the existing OwlCode bearer authentication:

- `POST /integrations/github/connect` creates a private connection request for
  the authenticated user and returns its Composio-hosted authorization URL.
- `GET /oauth/composio/github/verifier?session_uri=...` is the public Composio
  verifier. It creates a bounded ten-minute in-memory handoff and redirects to
  Clerk OAuth with S256 PKCE.
- `GET /oauth/composio/github/clerk-callback` is the separately registered Clerk
  browser callback. It consumes the handoff state before exchanging the code,
  verifies the Clerk OAuth token, and redeems the stored URI with
  `connectedAccounts.completeAuth({ userId, sessionUri })`.
- `/oauth/composio/github/success` and `/failure` are secret-free browser return
  pages and do not perform authorization.
- `GET /integrations/github` returns sanitized connection IDs and statuses owned
  by the authenticated user. It never returns credential state or tokens.
- `POST /integrations/github/revoke` with `{ "connectedAccountId": "..." }`
  first lists connections scoped to the authenticated user and GitHub toolkit;
  it refuses to revoke an ID outside that set.

The user must explicitly visit and approve the returned authorization URL.
Configure the project callback verifier in Composio under Settings → General →
Configuration. Composio holds the connection pending, sends only a single-use
`session_uri` to the verifier, checks that the authenticated Clerk user matches
the connection owner, and returns the activated connection ID and toolkit. The
server additionally requires the returned toolkit to be GitHub and verifies that
the active connection appears in a GitHub-and-user-scoped account list.

The session URI is opaque, expires after ten minutes, and is consumed on the
first completion attempt, including a mismatched-user attempt. Expiration and
replay are enforced by Composio. No callback `state`, origin, account ID, or
toolkit value is supplied or trusted by OwlCode.

Because Composio necessarily places `session_uri` in the verifier query string,
configure the public reverse proxy and observability stack to redact query
strings for this path. OwlCode does not log request URLs or the URI itself.

The CLI `/github` command starts the connection with its existing bearer token,
then the browser performs a fresh Clerk OAuth + PKCE authentication before
completion. `/github-status` reads the sanitized connection status. The handoff
is process-local and deliberately fails closed after restart or when callbacks
land on another replica. Use one server replica (or sticky routing to the same
process) for validation; multi-replica production requires an approved shared
ephemeral store.

## Local HTTPS tunnel validation

1. Start the API locally on port 3000.
2. Start a public HTTPS tunnel, for example:
   `cloudflared tunnel --url http://localhost:3000`
3. Set `OWLCODE_PUBLIC_API_URL` to the tunnel's HTTPS origin and restart the API.
4. In the Clerk OAuth application, register exactly:
   `<tunnel-origin>/oauth/composio/github/clerk-callback`
5. In Composio Settings → General → Configuration, set the callback verifier to:
   `<tunnel-origin>/oauth/composio/github/verifier`
6. Configure tunnel/proxy access logs to drop the query string for both callback
   paths. Do not paste callback URLs into issue trackers or terminal transcripts.
7. Run `/github`, finish GitHub consent and the subsequent Clerk sign-in, then run
   `/github-status`.

Tunnel origins can change between runs, so update both dashboard registrations
when that happens. Do not point production settings at a temporary tunnel.

If more than one active GitHub account exists for a user, tool execution fails
closed until an explicit account-selection design is implemented.
