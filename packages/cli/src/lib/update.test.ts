import { afterEach, describe, expect, test } from "bun:test";
import { updateOwlCode } from "./update";

const originalFetch = globalThis.fetch;
const originalBase = process.env.OWLCODE_RELEASE_BASE_URL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.OWLCODE_RELEASE_BASE_URL;
  else process.env.OWLCODE_RELEASE_BASE_URL = originalBase;
});

function stubFetch(status: number) {
  const urls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response("nope", { status, statusText: "Stub" });
  }) as typeof fetch;
  return urls;
}

describe("updateOwlCode", () => {
  test("downloads the installer from the latest GitHub release", async () => {
    delete process.env.OWLCODE_RELEASE_BASE_URL;
    const urls = stubFetch(404);
    await expect(updateOwlCode()).rejects.toThrow("Unable to download the updater (404 Stub)");
    expect(urls).toEqual(["https://github.com/Hirockpaul/owlcode-cli/releases/latest/download/install.sh"]);
  });

  test("honours OWLCODE_RELEASE_BASE_URL and trims a trailing slash", async () => {
    process.env.OWLCODE_RELEASE_BASE_URL = "https://example.test/releases/";
    const urls = stubFetch(403);
    await expect(updateOwlCode()).rejects.toThrow("403");
    expect(urls).toEqual(["https://example.test/releases/latest/download/install.sh"]);
  });
});
