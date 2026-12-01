import { describe, expect, test } from "bun:test";
import { getWelcomeLayout } from "./welcome-layout";

describe("welcome layout", () => {
  test("uses the complete centered layout in a standard terminal", () => {
    expect(getWelcomeLayout(100, 30)).toEqual({
      showLogo: true,
      showActions: true,
      showTip: true,
      stackActions: false,
      spacious: true,
    });
  });

  test("stacks actions on narrow terminals", () => {
    expect(getWelcomeLayout(80, 24).stackActions).toBe(true);
    expect(getWelcomeLayout(100, 24).stackActions).toBe(false);
  });

  test("keeps the prompt area clear on short terminals", () => {
    expect(getWelcomeLayout(100, 14)).toMatchObject({
      showLogo: false,
      showActions: false,
      showTip: false,
    });
  });
});
