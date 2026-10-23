import { afterEach, describe, expect, test } from "bun:test";
import { serializeToolResult } from "../lib/tool-result";
import {
  beginGithubConnection,
  completeGithubConnection,
  GithubAuthorizationError,
  listGithubConnections,
  revokeGithubConnection,
  searchGithubIssues,
  type ComposioClient,
} from "./composio-github";
import { composioGithubToolContracts } from "../tools/composio-github";
import { connectSchema } from "../routes/integrations";

const originalAuthConfig = process.env.COMPOSIO_GITHUB_AUTH_CONFIG_ID;
const originalToolkitVersion = process.env.COMPOSIO_GITHUB_TOOLKIT_VERSION;

afterEach(() => {
  if (originalAuthConfig === undefined) delete process.env.COMPOSIO_GITHUB_AUTH_CONFIG_ID;
  else process.env.COMPOSIO_GITHUB_AUTH_CONFIG_ID = originalAuthConfig;
  if (originalToolkitVersion === undefined) delete process.env.COMPOSIO_GITHUB_TOOLKIT_VERSION;
  else process.env.COMPOSIO_GITHUB_TOOLKIT_VERSION = originalToolkitVersion;
});

function mockClient(options: {
  accounts?: Array<{ id: string; status: "ACTIVE" | "REVOKED"; userId?: string }>;
  execute?: (signal?: AbortSignal) => Promise<unknown>;
  completeAuth?: (params: { userId: string; sessionUri: string }, signal?: AbortSignal) => Promise<unknown>;
} = {}) {
  const accounts = options.accounts ?? [{ id: "ca_owned", status: "ACTIVE" as const }];
  const calls: unknown[] = [];
  const client = {
    connectedAccounts: {
      list: async (query: unknown) => {
        calls.push({ type: "list", query });
        const { statuses, userIds } = query as { statuses?: string[]; userIds?: string[] };
        return {
          items: accounts.filter((account) =>
            (!statuses || statuses.includes(account.status)) &&
            (!userIds || !account.userId || userIds.includes(account.userId))
          ).map((account) => ({
            ...account, isDisabled: false, createdAt: "2026-01-01", updatedAt: "2026-01-01",
          })),
        };
      },
      link: async (userId: string, authConfigId: string) => ({
        id: "ca_pending", redirectUrl: `https://auth.example/${userId}/${authConfigId}`,
      }),
      completeAuth: async (params: { userId: string; sessionUri: string }, requestOptions?: { signal?: AbortSignal }) => {
        calls.push({ type: "completeAuth", userId: params.userId });
        if (options.completeAuth) return options.completeAuth(params, requestOptions?.signal);
        return { connectedAccountId: "ca_owned", toolkitSlug: "github" };
      },
      revoke: async (id: string) => {
        calls.push({ type: "revoke", id });
        const account = accounts.find((candidate) => candidate.id === id);
        if (account) account.status = "REVOKED";
        return { connectedAccount: { status: "REVOKED" }, revokedTokens: ["access_token"] };
      },
    },
    tools: {
      execute: async (slug: string, body: unknown, requestOptions?: { signal?: AbortSignal }) => {
        calls.push({ type: "execute", slug, body });
        if (options.execute) return options.execute(requestOptions?.signal);
        return { successful: true, error: null, data: { items: [{ title: "read-only result" }] } };
      },
    },
  } as unknown as ComposioClient;
  return { client, calls };
}

describe("Composio GitHub adapter", () => {
  test("validates the fixed read-only model contract", () => {
    const schema = composioGithubToolContracts.composio_github__search_issues.inputSchema;
    expect(schema.safeParse({ q: "repo:owner/repo is:issue", perPage: 20 }).success).toBe(true);
    expect(schema.safeParse({ q: "", perPage: 100 }).success).toBe(false);
    expect(schema.safeParse({ q: "ok", arbitraryAction: "GITHUB_DELETE_REPO" }).success).toBe(false);
  });

  test("executes only the fixed action for the authenticated user's active account", async () => {
    process.env.COMPOSIO_GITHUB_TOOLKIT_VERSION = "20261022_00";
    const { client, calls } = mockClient();
    const result = await searchGithubIssues("user_a", { q: "repo:owner/repo is:issue" }, undefined, client);
    expect(result).toEqual({ items: [{ title: "read-only result" }] });
    expect(calls).toContainEqual(expect.objectContaining({
      type: "execute",
      slug: "GITHUB_SEARCH_ISSUES",
      body: expect.objectContaining({ userId: "user_a", connectedAccountId: "ca_owned" }),
    }));
  });

  test("rejects missing, revoked, and ambiguous connections", async () => {
    process.env.COMPOSIO_GITHUB_TOOLKIT_VERSION = "20261022_00";
    await expect(searchGithubIssues("user_a", { q: "is:issue" }, undefined, mockClient({ accounts: [] }).client)).rejects.toThrow("not connected");
    await expect(searchGithubIssues("user_a", { q: "is:issue" }, undefined, mockClient({ accounts: [{ id: "ca_revoked", status: "REVOKED" }] }).client)).rejects.toThrow("not connected");
    await expect(searchGithubIssues("user_a", { q: "is:issue" }, undefined, mockClient({ accounts: [
      { id: "ca_1", status: "ACTIVE" }, { id: "ca_2", status: "ACTIVE" },
    ] }).client)).rejects.toThrow("Multiple");
  });

  test("propagates provider errors, cancellation, timeout, and result limits", async () => {
    process.env.COMPOSIO_GITHUB_TOOLKIT_VERSION = "20261022_00";
    const provider = mockClient({ execute: async () => ({ successful: false, error: "provider unavailable", data: {} }) });
    await expect(searchGithubIssues("user_a", { q: "is:issue" }, undefined, provider.client)).rejects.toThrow("provider rejected");

    const hanging = mockClient({ execute: (signal) => new Promise((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }) });
    await expect(searchGithubIssues("user_a", { q: "is:issue" }, undefined, hanging.client, 5)).rejects.toThrow();

    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    const cancelled = mockClient({ execute: async (signal) => {
      if (signal?.aborted) throw signal.reason;
      return { successful: true, error: null, data: {} };
    } });
    await expect(searchGithubIssues("user_a", { q: "is:issue" }, controller.signal, cancelled.client)).rejects.toThrow("cancelled");

    const oversized = mockClient({ execute: async () => ({ successful: true, error: null, data: { value: "x".repeat(1_048_577) } }) });
    const result = await searchGithubIssues("user_a", { q: "is:issue" }, undefined, oversized.client);
    expect(() => serializeToolResult(result)).toThrow("exceeds");
  });

  test("starts explicit auth and checks ownership before revocation", async () => {
    process.env.COMPOSIO_GITHUB_AUTH_CONFIG_ID = "ac_github";
    const { client, calls } = mockClient();
    await expect(beginGithubConnection("user_a", undefined, client)).resolves.toEqual({
      id: "ca_pending", redirectUrl: "https://auth.example/user_a/ac_github",
    });
    await expect(listGithubConnections("user_a", undefined, client)).resolves.toHaveLength(1);
    await expect(revokeGithubConnection("user_a", "ca_other", undefined, client)).rejects.toThrow("not found");
    await revokeGithubConnection("user_a", "ca_owned", undefined, client);
    expect(calls).toContainEqual({ type: "revoke", id: "ca_owned" });
  });

  test("denies issue search after revocation", async () => {
    process.env.COMPOSIO_GITHUB_TOOLKIT_VERSION = "20261022_00";
    const { client } = mockClient({ accounts: [
      { id: "ca_owned", status: "ACTIVE", userId: "user_a" },
    ] });
    await revokeGithubConnection("user_a", "ca_owned", undefined, client);
    await expect(searchGithubIssues("user_a", { q: "is:issue" }, undefined, client))
      .rejects.toThrow("not connected");
  });

  test("isolates connection inspection and revocation between users", async () => {
    const { client, calls } = mockClient({ accounts: [
      { id: "ca_a", status: "ACTIVE", userId: "user_a" },
      { id: "ca_b", status: "ACTIVE", userId: "user_b" },
    ] });
    await expect(listGithubConnections("user_a", undefined, client)).resolves.toEqual([
      expect.objectContaining({ id: "ca_a" }),
    ]);
    await expect(revokeGithubConnection("user_a", "ca_b", undefined, client)).rejects.toThrow("not found");
    expect(calls).not.toContainEqual({ type: "revoke", id: "ca_b" });
  });

  test("completes a single-use callback for the authenticated GitHub owner", async () => {
    const { client, calls } = mockClient({ accounts: [
      { id: "ca_owned", status: "ACTIVE", userId: "user_a" },
    ] });
    await expect(completeGithubConnection("user_a", "opaque-session-uri", undefined, client)).resolves.toEqual({
      connected: true,
      toolkit: "github",
    });
    expect(calls).toContainEqual({ type: "completeAuth", userId: "user_a" });
    expect(JSON.stringify(calls)).not.toContain("opaque-session-uri");
  });

  test("rejects cross-user, expired, replayed, and wrong-toolkit completions", async () => {
    const providerError = (status: number) => Object.assign(new Error("secret provider detail"), { status });
    const crossUser = mockClient({ completeAuth: async () => { throw providerError(400); } });
    await expect(completeGithubConnection("user_b", "opaque", undefined, crossUser.client))
      .rejects.toMatchObject({ kind: "invalid" });

    for (const label of ["expired", "replayed"]) {
      const unavailable = mockClient({ completeAuth: async () => { throw providerError(404); } });
      await expect(completeGithubConnection("user_a", label, undefined, unavailable.client))
        .rejects.toMatchObject({ kind: "expired_or_replayed" });
    }

    const wrongToolkit = mockClient({
      completeAuth: async () => ({ connectedAccountId: "ca_owned", toolkitSlug: "slack" }),
    });
    await expect(completeGithubConnection("user_a", "opaque", undefined, wrongToolkit.client))
      .rejects.toThrow("did not complete a GitHub connection");
  });

  test("sanitizes callback provider errors and propagates callback cancellation", async () => {
    const failed = mockClient({
      completeAuth: async () => { throw new Error("api_key=do-not-expose"); },
    });
    await expect(completeGithubConnection("user_a", "opaque", undefined, failed.client))
      .rejects.toEqual(new GithubAuthorizationError("GitHub authorization provider request failed", "provider"));

    const controller = new AbortController();
    controller.abort(new Error("callback cancelled"));
    const cancelled = mockClient({ completeAuth: async (_params, signal) => {
      if (signal?.aborted) throw signal.reason;
      return { connectedAccountId: "ca_owned", toolkitSlug: "github" };
    } });
    await expect(completeGithubConnection("user_a", "opaque", controller.signal, cancelled.client))
      .rejects.toThrow("callback cancelled");
  });

  test("fails closed when the completed account is not active and owned", async () => {
    const { client } = mockClient({ accounts: [
      { id: "ca_owned", status: "REVOKED", userId: "user_a" },
      { id: "ca_other", status: "ACTIVE", userId: "user_b" },
    ] });
    await expect(completeGithubConnection("user_a", "opaque", undefined, client))
      .rejects.toThrow("not owned by this user");
  });

  test("rejects caller-supplied callback URLs and arbitrary connection input", () => {
    expect(connectSchema.safeParse({}).success).toBe(true);
    expect(connectSchema.safeParse({ callbackUrl: "https://attacker.example/callback" }).success).toBe(false);
    expect(connectSchema.safeParse({ action: "GITHUB_DELETE_REPO" }).success).toBe(false);
  });

  test("surfaces account authorization failures without exposing credentials", async () => {
    process.env.COMPOSIO_GITHUB_AUTH_CONFIG_ID = "ac_github";
    const { client } = mockClient();
    client.connectedAccounts.link = async () => {
      throw new Error("authorization denied");
    };
    await expect(beginGithubConnection("user_a", undefined, client)).rejects.toThrow("provider request failed");
  });
});
