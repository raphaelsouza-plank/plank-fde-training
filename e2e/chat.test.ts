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

  it("bakes no conversation id into the page: each visit gets its own", async () => {
    // The header reads the session, so the page renders per request, and the chat's
    // new conversation id with it: two visits never share one.
    const [first, second] = await Promise.all(
      [1, 2].map(
        async () =>
          UUID.exec(await (await fetch(`${BASE_URL}/chat`)).text())?.[0],
      ),
    );
    expect(first).not.toBe(second);
  });
});

describe("GET /api/chat (production build)", () => {
  it("gives no conversation the server doesn't keep for the caller: a 404, never cached, and a 400 without an id", async () => {
    const unknown = await fetch(`${BASE_URL}/api/chat?id=no-such-chat`);
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("Cache-Control")).toBe("no-store");
    expect(await unknown.json()).toEqual({
      error: "No such conversation.",
      issues: [],
    });

    expect((await fetch(`${BASE_URL}/api/chat`)).status).toBe(400);
  });
});
