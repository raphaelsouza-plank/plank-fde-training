import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("unknown URL (production build)", () => {
  it("responds with a 404 status and the not-found page", async () => {
    const response = await fetch(`${BASE_URL}/this-page-does-not-exist`);
    const html = await response.text();

    expect(response.status).toBe(404);
    expect(html).toContain("<title>Page not found · WorkBot</title>");
    expect(html).toContain(">Page not found</h1>");
    // Rendered inside the root layout, so the site header is still there.
    expect(html).toContain('<nav aria-label="Main">');
  });

  it("tells search engines not to index it", async () => {
    const html = await (await fetch(`${BASE_URL}/missing/nested/path`)).text();

    expect(html).toContain('<meta name="robots" content="noindex"/>');
  });
});
