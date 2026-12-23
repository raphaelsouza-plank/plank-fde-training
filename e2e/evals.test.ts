import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /admin/evals (production build)", () => {
  it("renders the recorded runs, the day's fallbacks, the framework comparison and the fleet in the admin shell", async () => {
    const response = await fetch(`${BASE_URL}/admin/evals`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Evals · WorkBot</title>");
    expect(html).toContain(">Recorded runs</h2>");
    expect(html).toContain(">Fallbacks today</h2>");
    expect(html).toContain(">Framework comparison</h2>");
    expect(html).toContain(">The fleet</h2>");
    // docs/frameworks.md is read on the server: its averages table is on the page.
    expect(html).toContain(">Claude Agent SDK</td>");
    expect(html).toContain('href="/admin/evals"');
    // Every section either shows data or says it has none: no error.
    expect(html).not.toContain('role="alert"');
  });
});
