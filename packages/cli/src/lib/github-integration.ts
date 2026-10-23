import open from "open";
import { apiClient } from "./api-client";
import { getErrorMessage } from "./http-errors";

export async function openGithubAuthorization() {
  const response = await apiClient.integrations.github.connect.$post();
  if (!response.ok) throw new Error(await getErrorMessage(response));
  const data = await response.json();
  if (typeof data.redirectUrl !== "string") throw new Error("Authorization URL was not returned");
  const redirectUrl = new URL(data.redirectUrl);
  if (redirectUrl.protocol !== "https:" || !redirectUrl.hostname.endsWith(".composio.dev")) {
    throw new Error("Authorization URL is not hosted by Composio");
  }
  await open(redirectUrl.toString());
}

export async function getGithubConnectionSummary() {
  const response = await apiClient.integrations.github.$get();
  if (!response.ok) throw new Error(await getErrorMessage(response));
  const data = await response.json();
  if (data.connections.length === 0) return "GitHub is not connected";
  const statuses = data.connections.map((connection) => connection.status);
  return `GitHub connection: ${statuses.join(", ")}`;
}
