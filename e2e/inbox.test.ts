import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /admin/inbox (production build)", () => {
  it("shows the upload, the documents, and the outbox with its reminders button", async () => {
    const response = await fetch(`${BASE_URL}/admin/inbox`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Inbox · WorkBot</title>");
    expect(html).toContain(">Inbox</h1>");
    expect(html).toMatch(/<button[^>]*>Upload documents<\/button>/);
    const input = html.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? "";
    expect(input).toContain('name="documents"');
    expect(input).toContain("multiple");
    expect(html).toContain(">Documents</h2>");
    expect(html).toContain("No documents yet.");
    expect(html).toContain(">Outbox</h2>");
    expect(html).toMatch(/<button[^>]*>Run the reminders now<\/button>/);
  });

  it("is in the admin navigation", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/inbox`)).text();
    const nav = html.match(/<nav aria-label="Admin">.*?<\/nav>/)?.[0] ?? "";

    expect(nav).toMatch(/href="\/admin\/inbox"/);
  });
});
