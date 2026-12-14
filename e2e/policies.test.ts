import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("/policies (production build)", () => {
  it("lists at least 8 policies, each linking to its page", async () => {
    const response = await fetch(`${BASE_URL}/policies`);
    const html = await response.text();
    const links = html.match(/href="\/policies\/[a-z0-9-]+"/g) ?? [];

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Policies · WorkBot</title>");
    expect(html).toContain(">Policies</h1>");
    expect(new Set(links).size).toBeGreaterThanOrEqual(8);
    expect(html).toContain('href="/policies/expenses"');
    expect(html).toContain('href="/policies/travel"');
  });

  it("renders a policy at /policies/<slug>", async () => {
    const response = await fetch(`${BASE_URL}/policies/travel`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Travel policy · WorkBot</title>");
    expect(html).toContain(
      '<link rel="canonical" href="http://localhost:3000/policies/travel"/>',
    );
    expect(html).toContain(">Travel</h1>");
    expect(html).toMatch(/<h2[^>]*>Booking work travel and hotels<\/h2>/);
    expect(html).toContain("<table");
  });

  it("renders every one of the 9 policies it lists, from the knowledge base", async () => {
    const html = await (await fetch(`${BASE_URL}/policies`)).text();
    const slugs = [
      ...new Set(
        [...html.matchAll(/href="\/policies\/([a-z0-9-]+)"/g)].map(
          ([, slug]) => slug!,
        ),
      ),
    ];

    expect(slugs).toHaveLength(9);
    expect(slugs).toContain("refunds");
    for (const slug of slugs) {
      const page = await fetch(`${BASE_URL}/policies/${slug}`);
      expect(page.status, slug).toBe(200);
      expect(await page.text(), slug).toMatch(/<h2[^>]*>Purpose of the /);
    }
  });

  it("shows the not-found page, kept out of search, for an unknown policy", async () => {
    const response = await fetch(`${BASE_URL}/policies/does-not-exist`);
    const html = await response.text();

    // With Cache Components, an unknown slug is checked after the prerendered shell
    // has started streaming: the first request for a slug answers 200 (a "soft 404")
    // and later ones 404. Either way the not-found page arrives in the React payload
    // with a noindex tag.
    expect([200, 404]).toContain(response.status);
    expect(html).toContain("does not exist or has moved");
    expect(html).not.toContain(">All policies<");
    expect(html).toContain('<meta name="robots" content="noindex"/>');
  });

  it("is linked from the header on every page", async () => {
    const html = await (await fetch(`${BASE_URL}/requests`)).text();

    expect(html).toMatch(
      /<nav aria-label="Main"[^>]*>.*href="\/policies"[^>]*>Policies<\/a>.*<\/nav>/,
    );
  });
});
