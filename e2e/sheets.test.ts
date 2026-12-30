import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /admin/sheets (production build)", () => {
  it("shows the upload for an admin and the sheets, none yet", async () => {
    const response = await fetch(`${BASE_URL}/admin/sheets`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Sheets · WorkBot</title>");
    expect(html).toContain(">Sheets</h1>");
    expect(html).toMatch(/<button[^>]*>Upload a sheet<\/button>/);
    const input = html.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? "";
    expect(input).toContain('name="sheet"');
    expect(html).toContain("No sheets yet.");
  });

  it("is in the admin navigation", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/sheets`)).text();
    const nav = html.match(/<nav aria-label="Admin">.*?<\/nav>/)?.[0] ?? "";

    expect(nav).toMatch(/href="\/admin\/sheets"/);
  });
});
