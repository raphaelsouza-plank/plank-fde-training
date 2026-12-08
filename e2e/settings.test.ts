import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET /admin/settings (production build)", () => {
  it("renders the deployment section", async () => {
    const response = await fetch(`${BASE_URL}/admin/settings`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Settings · WorkBot</title>");
    expect(html).toContain(">Deployment</h2>");
    expect(html).toContain(">production</span>");
    // CI and local builds are not on Vercel, so git details are unavailable.
    expect(html).toContain("Not available");
  });

  it("sits in the admin shell, with Settings marked in the side navigation", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/settings`)).text();
    const nav = html.match(/<nav aria-label="Admin">.*?<\/nav>/)?.[0];

    expect(nav).toMatch(
      /<a(?=[^>]*href="\/admin\/settings")(?=[^>]*aria-current="page")[^>]*>/,
    );
    expect(nav?.match(/aria-current="page"/g)).toHaveLength(1);
  });
});

describe("GET /settings (production build)", () => {
  it("redirects permanently to /admin/settings", async () => {
    const response = await fetch(`${BASE_URL}/settings`, {
      redirect: "manual",
    });

    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("/admin/settings");
  });
});
