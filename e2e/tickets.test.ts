import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /admin/tickets (production build)", () => {
  it("shows the copy, when it was pulled and the Sync now button", async () => {
    const response = await fetch(`${BASE_URL}/admin/tickets`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Tickets · WorkBot</title>");
    expect(html).toContain(">Tickets</h1>");
    expect(html).toContain("Never pulled yet.");
    // WorkBot's own requests are tickets too, and other tests file some on this server.
    expect(html).toMatch(/No tickets in the copy\.|>Ticket<\/th>/);
    // A submit button, so a click runs the form's action.
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Sync now<\/button>/);
  });

  it("shows the Cache card with its reads, hit rate and median age", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/tickets`)).text();

    expect(html).toContain(">Cache</div>");
    expect(html).toContain(">Reads</dt>");
    expect(html).toContain(">Hit rate</dt>");
    expect(html).toContain(">Median age</dt>");
  });

  it("is in the admin navigation", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/tickets`)).text();
    const nav = html.match(/<nav aria-label="Admin">.*?<\/nav>/)?.[0] ?? "";

    expect(nav).toMatch(/href="\/admin\/tickets"/);
  });
});
