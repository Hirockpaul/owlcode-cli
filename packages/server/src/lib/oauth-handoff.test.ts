import { describe, expect, test } from "bun:test";
import { createOAuthHandoffStore } from "./oauth-handoff";

describe("OAuth handoff store", () => {
  test("is single-use and expires without persisting callback material", () => {
    let now = 100;
    const store = createOAuthHandoffStore({ ttlMs: 10, now: () => now });
    const first = store.create("session-one");
    expect(store.consume(first.state)?.sessionUri).toBe("session-one");
    expect(store.consume(first.state)).toBeNull();

    const second = store.create("session-two");
    now = 111;
    expect(store.consume(second.state)).toBeNull();
    expect(store.size()).toBe(0);
  });

  test("bounds pending handoffs", () => {
    const store = createOAuthHandoffStore({ maxPending: 1 });
    store.create("session-one");
    expect(() => store.create("session-two")).toThrow("Too many pending");
  });
});
