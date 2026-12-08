import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /admin (production build)", () => {
  it("returns 200 with the admin overview", async () => {
    const response = await fetch(`${BASE_URL}/admin`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Admin · WorkBot</title>");
    expect(html).toContain(">Overview</h1>");
  });

  it("has a side navigation with Overview marked as the current page", async () => {
    const html = await (await fetch(`${BASE_URL}/admin`)).text();
    const nav = html.match(/<nav aria-label="Admin">.*?<\/nav>/)?.[0];

    expect(nav).toBeDefined();
    // Attribute order differs between renderers, so look ahead for both.
    expect(nav).toMatch(
      /<a(?=[^>]*href="\/admin")(?=[^>]*aria-current="page")[^>]*>/,
    );
    expect(nav?.match(/aria-current="page"/g)).toHaveLength(1);
    expect(nav).toContain('href="/requests"');
    expect(nav).toContain('href="/settings"');
  });
});
