import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /admin/assistant (production build)", () => {
  it("serves the console's assistant, linked from the console's navigation", async () => {
    const response = await fetch(`${BASE_URL}/admin/assistant`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Assistant · WorkBot</title>");
    expect(html).toContain(">Assistant</h1>");
    const nav = html.match(/<nav aria-label="Admin">.*?<\/nav>/)?.[0];
    expect(nav).toMatch(/href="\/admin\/assistant"/);
  });
});

describe("links to the chat (production build)", () => {
  it("are in the header and on the landing page", async () => {
    const html = await (await fetch(`${BASE_URL}/`)).text();
    const header = html.match(/<nav aria-label="Main"[\s\S]*?<\/nav>/)?.[0];
    expect(header).toMatch(/href="\/chat"/);
    const main = html.slice(html.indexOf("<main"));
    expect(main).toMatch(/<a[^>]*href="\/chat"[^>]*>[\s\S]*?Chat<\/a>/);
  });
});
