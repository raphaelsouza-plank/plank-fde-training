import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe("GET /chat (production build)", () => {
  it("serves the prerendered chat shell, linked from the header", async () => {
    const response = await fetch(`${BASE_URL}/chat`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(">Chat</h1>");
    // The conversations load in the browser, behind a Suspense fallback.
    expect(html).toContain("Loading the chat");
    expect(html).toMatch(/<nav aria-label="Main"[\s\S]*href="\/chat"/);
  });

  it("bakes no conversation id into the page", async () => {
    const html = await (await fetch(`${BASE_URL}/chat`)).text();
    expect(html).not.toMatch(UUID);
  });
});
