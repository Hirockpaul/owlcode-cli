import { Composio } from "@composio/core";

export const COMPOSIO_GITHUB_TOOL_SLUG = "GITHUB_SEARCH_ISSUES";
const COMPOSIO_TIMEOUT_MS = 15_000;

export type ComposioClient = Pick<Composio, "tools" | "connectedAccounts">;

export class GithubAuthorizationError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid" | "expired_or_replayed" | "provider",
  ) {
    super(message);
    this.name = "GithubAuthorizationError";
  }
}

function getClient(): ComposioClient {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey) throw new Error("GitHub integration is not configured");
  return new Composio({ apiKey, allowTracking: false });
}

function executionSignal(signal?: AbortSignal, timeoutMs = COMPOSIO_TIMEOUT_MS) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function sanitizedIntegrationError(signal?: AbortSignal): Error {
  if (signal?.aborted) {
    return signal.reason instanceof Error ? signal.reason : new Error("GitHub integration request was cancelled");
  }
  return new Error("GitHub integration provider request failed");
}

function providerStatus(error: unknown, seen = new Set<object>()): number | undefined {
  if (!error || typeof error !== "object" || seen.has(error)) return undefined;
  seen.add(error);
  const record = error as Record<string, unknown>;
  for (const key of ["status", "statusCode"]) {
    const value = record[key];
    if (typeof value === "number" && Number.isInteger(value)) return value;
  }
  for (const key of ["cause", "error", "response"]) {
    const nested = providerStatus(record[key], seen);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

async function activeGithubAccount(client: ComposioClient, userId: string, signal?: AbortSignal) {
  let response;
  try {
    response = await client.connectedAccounts.list({
      userIds: [userId], toolkitSlugs: ["github"], statuses: ["ACTIVE"], limit: 2,
    }, { signal: executionSignal(signal) });
  } catch {
    throw sanitizedIntegrationError(signal);
  }
  if (response.items.length === 0) {
    throw new Error("GitHub account is not connected or the connection is no longer active");
  }
  if (response.items.length > 1) {
    throw new Error("Multiple GitHub accounts are connected; explicit account selection is not enabled");
  }
  return response.items[0]!;
}

export type GithubIssueSearchInput = {
  q: string;
  sort?: "comments" | "reactions" | "created" | "updated" | "interactions";
  order?: "asc" | "desc";
  page?: number;
  perPage?: number;
};

export async function searchGithubIssues(
  userId: string,
  input: GithubIssueSearchInput,
  signal?: AbortSignal,
  client: ComposioClient = getClient(),
  timeoutMs = COMPOSIO_TIMEOUT_MS,
) {
  const requestSignal = executionSignal(signal, timeoutMs);
  const version = process.env.COMPOSIO_GITHUB_TOOLKIT_VERSION;
  if (!version) throw new Error("GitHub integration toolkit version is not configured");
  const account = await activeGithubAccount(client, userId, requestSignal);
  let result;
  try {
    result = await client.tools.execute(COMPOSIO_GITHUB_TOOL_SLUG, {
      userId,
      connectedAccountId: account.id,
      version,
      arguments: {
        q: input.q,
        ...(input.sort ? { sort: input.sort } : {}),
        ...(input.order ? { order: input.order } : {}),
        page: input.page ?? 1,
        per_page: input.perPage ?? 20,
      },
    }, { signal: requestSignal });
  } catch {
    throw sanitizedIntegrationError(requestSignal);
  }

  if (!result.successful || result.error) {
    throw new Error("GitHub provider rejected the read-only request");
  }
  return result.data;
}

export async function beginGithubConnection(
  userId: string,
  signal?: AbortSignal,
  client: ComposioClient = getClient(),
) {
  const requestSignal = executionSignal(signal);
  const authConfigId = process.env.COMPOSIO_GITHUB_AUTH_CONFIG_ID;
  if (!authConfigId) throw new Error("GitHub integration auth configuration is not configured");
  let request;
  try {
    request = await client.connectedAccounts.link(userId, authConfigId, {}, { signal: requestSignal });
  } catch {
    throw sanitizedIntegrationError(requestSignal);
  }
  return { id: request.id, redirectUrl: request.redirectUrl };
}

export async function completeGithubConnection(
  userId: string,
  sessionUri: string,
  signal?: AbortSignal,
  client: ComposioClient = getClient(),
) {
  const requestSignal = executionSignal(signal);
  let completed;
  try {
    completed = await client.connectedAccounts.completeAuth({ userId, sessionUri }, {
      signal: requestSignal,
    });
  } catch (error) {
    if (requestSignal.aborted) throw sanitizedIntegrationError(requestSignal);
    const status = providerStatus(error);
    if (status === 400) {
      throw new GithubAuthorizationError(
        "GitHub authorization could not be completed for this user",
        "invalid",
      );
    }
    if (status === 404) {
      throw new GithubAuthorizationError(
        "GitHub authorization session is invalid, expired, or already used",
        "expired_or_replayed",
      );
    }
    throw new GithubAuthorizationError("GitHub authorization provider request failed", "provider");
  }

  if (completed.toolkitSlug.toLowerCase() !== "github") {
    throw new GithubAuthorizationError("Authorization did not complete a GitHub connection", "invalid");
  }

  let accounts;
  try {
    accounts = await client.connectedAccounts.list({
      userIds: [userId], toolkitSlugs: ["github"], statuses: ["ACTIVE"], limit: 20,
    }, { signal: requestSignal });
  } catch {
    throw new GithubAuthorizationError("GitHub authorization status could not be verified", "provider");
  }
  if (!accounts.items.some((account) => account.id === completed.connectedAccountId)) {
    throw new GithubAuthorizationError("Completed GitHub connection is not owned by this user", "invalid");
  }

  return { connected: true as const, toolkit: "github" as const };
}

export async function listGithubConnections(
  userId: string,
  signal?: AbortSignal,
  client: ComposioClient = getClient(),
) {
  let response;
  try {
    response = await client.connectedAccounts.list({
      userIds: [userId], toolkitSlugs: ["github"], limit: 20,
    }, { signal: executionSignal(signal) });
  } catch {
    throw sanitizedIntegrationError(signal);
  }
  return response.items.map(({ id, status, isDisabled, createdAt, updatedAt }) => ({
    id, status, isDisabled, createdAt, updatedAt,
  }));
}

export async function revokeGithubConnection(
  userId: string,
  connectedAccountId: string,
  signal?: AbortSignal,
  client: ComposioClient = getClient(),
) {
  const owned = await listGithubConnections(userId, signal, client);
  if (!owned.some((account) => account.id === connectedAccountId)) {
    throw new Error("GitHub connection not found");
  }
  try {
    return await client.connectedAccounts.revoke(connectedAccountId, {
      signal: executionSignal(signal),
    });
  } catch {
    throw sanitizedIntegrationError(signal);
  }
}
