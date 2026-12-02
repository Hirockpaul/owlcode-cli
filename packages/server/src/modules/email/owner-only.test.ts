import { afterEach, describe, expect, test } from "bun:test";
import { Mode } from "@owlcode/shared";
import { isEmailOwner } from "./config";
import { createTools, getExplicitServerTool } from "../../tools";

const original = process.env.EMAIL_OWNER_USER_ID;
afterEach(() => {
  if (original === undefined) delete process.env.EMAIL_OWNER_USER_ID;
  else process.env.EMAIL_OWNER_USER_ID = original;
});

describe("Zoye is owner-only", () => {
  test("isEmailOwner matches only the configured owner", () => {
    expect(isEmailOwner("user_1", "user_1")).toBe(true);
    expect(isEmailOwner("user_2", "user_1")).toBe(false);
  });

  test("isEmailOwner fails closed when no owner or user is set", () => {
    expect(isEmailOwner("user_1", undefined)).toBe(false);
    expect(isEmailOwner("user_1", "")).toBe(false);
    expect(isEmailOwner(undefined, "user_1")).toBe(false);
    expect(isEmailOwner("", "")).toBe(false);
  });

  test("only the owner receives the zoye tools", () => {
    process.env.EMAIL_OWNER_USER_ID = "owner";
    expect(Object.keys(createTools(Mode.PLAN, undefined, { userId: "owner" })).some((name) => name.startsWith("zoye_"))).toBe(true);
    expect(Object.keys(createTools(Mode.PLAN, undefined, { userId: "someone-else" })).some((name) => name.startsWith("zoye_"))).toBe(false);
  });

  test("no one receives the zoye tools when the owner is not configured", () => {
    delete process.env.EMAIL_OWNER_USER_ID;
    expect(Object.keys(createTools(Mode.PLAN, undefined, { userId: "owner" })).some((name) => name.startsWith("zoye_"))).toBe(false);
  });

  test("email slash commands are forced only for the owner", () => {
    process.env.EMAIL_OWNER_USER_ID = "owner";
    expect(getExplicitServerTool("/email-drafts", "owner")).toBe("zoye_list_drafts");
    expect(getExplicitServerTool("/email-drafts", "someone-else")).toBeUndefined();
    expect(getExplicitServerTool("/email-drafts")).toBeUndefined();
    expect(getExplicitServerTool("/search cats", "someone-else")).toBe("searchWeb");
  });
});
