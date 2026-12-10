import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /dashboards (production build)", () => {
  it("serves the generator with its 3 examples, linked from the header", async () => {
    const response = await fetch(`${BASE_URL}/dashboards`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(">Dashboards</h1>");
    for (const example of [
      "Operations dashboard",
      "Request intake form",
      "Request timeline",
    ]) {
      expect(html).toContain(example);
    }
    expect(html).toContain('aria-label="What should the page show?"');
    expect(html).toMatch(/<nav aria-label="Main"[\s\S]*href="\/dashboards"/);
  });
});
