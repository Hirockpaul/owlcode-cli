import { describe, expect, test } from "bun:test";
import { parsePreviewConfig } from "./config";

describe("parsePreviewConfig", () => {
  test("reads the file config and builds the public URL", () => {
    expect(parsePreviewConfig({ subdomain: "App", domain: "Example.com" }, {})).toEqual({
      subdomain: "app", domain: "example.com", url: "https://app.example.com",
    });
  });

  test("environment variables override the file", () => {
    const config = parsePreviewConfig(
      { subdomain: "file", domain: "file.dev" },
      { OWLCODE_PREVIEW_SUBDOMAIN: "env", OWLCODE_PREVIEW_DOMAIN: "env.dev" },
    );
    expect(config?.url).toBe("https://env.env.dev");
  });

  test("returns null when missing or not valid DNS names", () => {
    expect(parsePreviewConfig(undefined, {})).toBeNull();
    expect(parsePreviewConfig({ subdomain: "app" }, {})).toBeNull();
    expect(parsePreviewConfig({ subdomain: "a b", domain: "example.com" }, {})).toBeNull();
    expect(parsePreviewConfig({ subdomain: "app", domain: "localhost" }, {})).toBeNull();
    expect(parsePreviewConfig({ subdomain: "../x", domain: "example.com" }, {})).toBeNull();
    expect(parsePreviewConfig("nope", {})).toBeNull();
  });
});
