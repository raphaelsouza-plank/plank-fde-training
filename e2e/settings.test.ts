import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /settings (production build)", () => {
  it("renders the deployment section", async () => {
    const response = await fetch(`${BASE_URL}/settings`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Settings · WorkBot</title>");
    expect(html).toContain(">Deployment</h2>");
    expect(html).toContain(">production</span>");
    // CI and local builds are not on Vercel, so git details are unavailable.
    expect(html).toContain("Not available");
  });
});
