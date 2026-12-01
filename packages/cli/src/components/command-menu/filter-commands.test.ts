import { describe, expect, test } from "bun:test";
import { getFilteredCommands } from "./filter-commands";

describe("slash command menu", () => {
  test("shows the primary conversation actions before one email entry", () => {
    expect(getFilteredCommands("").slice(0, 5).map((command) => command.name)).toEqual([
      "new",
      "search",
      "agents",
      "models",
      "email",
    ]);
  });

  test("filters commands by the typed prefix", () => {
    expect(getFilteredCommands("new").map((command) => command.name)).toEqual(["new"]);
    expect(getFilteredCommands("EMAIL").map((command) => command.name)).toEqual(["email"]);
    expect(getFilteredCommands("missing")).toEqual([]);
  });
});
