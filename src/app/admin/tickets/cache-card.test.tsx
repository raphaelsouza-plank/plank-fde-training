import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CacheCard, formatAge } from "./cache-card";

describe("CacheCard", () => {
  it("shows the reads, the hit rate and the median age, then the hits, stale reads and misses", () => {
    const html = renderToStaticMarkup(
      <CacheCard
        summary={{
          reads: 8,
          hits: 5,
          stale: 2,
          misses: 1,
          hitRate: 0.625,
          medianAgeMs: 12 * 60 * 1000,
        }}
      />,
    );
    expect(html).toContain(">Cache</div>");
    expect(html).toMatch(/Reads<\/dt><dd[^>]*>8<\/dd>/);
    expect(html).toMatch(/Hit rate<\/dt><dd[^>]*>63%<\/dd>/);
    expect(html).toMatch(/Median age<\/dt><dd[^>]*>12 min<\/dd>/);
    expect(html).toContain("5 fresh, 2 stale, 1 miss.");
  });

  it("shows dashes and no reads yet before the first read", () => {
    const html = renderToStaticMarkup(
      <CacheCard
        summary={{
          reads: 0,
          hits: 0,
          stale: 0,
          misses: 0,
          hitRate: null,
          medianAgeMs: null,
        }}
      />,
    );
    expect(html).toMatch(/Hit rate<\/dt><dd[^>]*>—<\/dd>/);
    expect(html).toMatch(/Median age<\/dt><dd[^>]*>—<\/dd>/);
    expect(html).toContain("No reads yet.");
  });
});

describe("formatAge", () => {
  it("uses the largest whole unit that fits", () => {
    expect(formatAge(0)).toBe("0 s");
    expect(formatAge(42_000)).toBe("42 s");
    expect(formatAge(12 * 60_000)).toBe("12 min");
    expect(formatAge(3 * 3_600_000)).toBe("3 h");
    // Rounded down, so just under an hour never reads as 60 min.
    expect(formatAge(3_599_999)).toBe("59 min");
  });
});
