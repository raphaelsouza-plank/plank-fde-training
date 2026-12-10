import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("the visitor cookie (production build)", () => {
  it("gives a browser's first page visit a lasting visitor id, and keeps it after", async () => {
    const first = await fetch(`${BASE_URL}/requests/new`);
    const cookie = first.headers.get("set-cookie") ?? "";
    expect(first.status).toBe(200);
    expect(cookie).toMatch(/^workbot_visitor=[0-9a-f-]{36};/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Max-Age=31536000/);

    const id = cookie.split(";")[0]!;
    const again = await fetch(`${BASE_URL}/requests/new`, {
      headers: { cookie: id },
    });
    expect(again.headers.get("set-cookie")).toBeNull();
  });

  it("gives API callers, the share image and prefetches no visitor id", async () => {
    for (const [path, headers] of [
      ["/api/health", {}],
      ["/opengraph-image", {}],
      ["/requests", { "next-router-prefetch": "1", rsc: "1" }],
    ] as const) {
      const response = await fetch(`${BASE_URL}${path}`, { headers });
      expect(response.headers.get("set-cookie"), path).toBeNull();
    }
  });
});
