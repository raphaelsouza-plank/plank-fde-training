import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /robots.txt (production build)", () => {
  it("serves plain text that disallows the whole site to every crawler", async () => {
    const response = await fetch(`${BASE_URL}/robots.txt`);
    const lines = (await response.text())
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(lines).toEqual(["User-Agent: *", "Disallow: /"]);
  });
});
