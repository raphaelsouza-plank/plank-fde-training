import { describe, expect, it } from "vitest";

import robots from "./robots";

describe("robots", () => {
  it("disallows every path for every user agent, with no exceptions", () => {
    expect(robots()).toStrictEqual({
      rules: { userAgent: "*", disallow: "/" },
    });
  });
});
