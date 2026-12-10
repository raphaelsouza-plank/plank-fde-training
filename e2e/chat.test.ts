import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /chat (production build)", () => {
  it("serves the chat page, with its message box, linked from the header", async () => {
    const response = await fetch(`${BASE_URL}/chat`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<h1");
    expect(html).toContain(">Chat</h1>");
    expect(html).toMatch(/<textarea[^>]*aria-label="Message"/);
    expect(html).toMatch(/<nav aria-label="Main"[\s\S]*href="\/chat"/);
  });
});
