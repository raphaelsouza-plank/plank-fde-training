import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /admin/traces (production build)", () => {
  it("renders the last 24 hours of model calls in the admin shell", async () => {
    const response = await fetch(`${BASE_URL}/admin/traces`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Traces · WorkBot</title>");
    expect(html).toContain(">Spend by tenant</h2>");
    expect(html).toContain(">Spend and latency by prompt version</h2>");
    expect(html).toContain(">Latest calls</h2>");
    expect(html).toContain('href="/admin/traces"');
  });
});
