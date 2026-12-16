import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /admin/prompts (production build)", () => {
  it("shows version 1, seeded from the code, with the split and add-a-version forms", async () => {
    const response = await fetch(`${BASE_URL}/admin/prompts`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Prompts · WorkBot</title>");
    expect(html).toContain(">Prompts</h1>");
    expect(html).toContain("workbot/system");
    expect(html).toContain("Seeded from the code.");
    expect(html).toContain("100%");
    const share = html.match(/<input[^>]*name="share-1"[^>]*>/)?.[0] ?? "";
    expect(share).toContain('value="100"');
    expect(html).toMatch(/<button[^>]*>Save the split<\/button>/);
    expect(html).toMatch(/<textarea[^>]*name="text"/);
    expect(html).toMatch(/<button[^>]*>Add a version<\/button>/);
  });

  it("is in the admin navigation", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/prompts`)).text();
    const nav = html.match(/<nav aria-label="Admin">.*?<\/nav>/)?.[0] ?? "";

    expect(nav).toMatch(/href="\/admin\/prompts"/);
  });
});
