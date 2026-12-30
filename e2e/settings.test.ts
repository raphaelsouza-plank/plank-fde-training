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
    // The layout first sends a plain nav (the Suspense fallback, nothing marked), then
    // streams the marked one in; where each lands in the HTML depends on the page's
    // size, so look at every Admin nav.
    const navs = [...html.matchAll(/<nav aria-label="Admin">.*?<\/nav>/g)].map(
      (match) => match[0],
    );
    const marked = navs.filter((nav) => nav.includes('aria-current="page"'));

    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatch(
      /<a(?=[^>]*href="\/admin\/settings")(?=[^>]*aria-current="page")[^>]*>/,
    );
    expect(marked[0]!.match(/aria-current="page"/g)).toHaveLength(1);
  });
});

describe("What WorkBot remembers, on /admin/settings (production build)", () => {
  it("shows a new browser that nothing is remembered yet, and keeps the deployment section", async () => {
    const html = await (
      await fetch(`${BASE_URL}/admin/settings`, {
        headers: {
          cookie: "workbot_visitor=0b6b4b8e-3c1f-4d2a-9e5f-7a8b9c0d1e2f",
          // A cookie of its own: e2e/setup.ts adds no key, so send the admin's.
          authorization: `Bearer ${inject("adminKey")}`,
        },
      })
    ).text();
    // React marks where an interpolated value meets text; the reader sees one heading.
    const text = html.replaceAll("<!-- -->", "");

    expect(text).toContain(">What WorkBot remembers</h2>");
    expect(html).toContain("remember anything about you yet");
    expect(html).toContain(">Deployment</h2>");
  });
});

describe("Your GitHub token, on /admin/settings (production build)", () => {
  it("offers a signed-in person a password field to connect their own token, with none connected yet", async () => {
    const html = await (
      await fetch(`${BASE_URL}/admin/settings`, {
        headers: { authorization: `Bearer ${inject("adminKey")}` },
      })
    ).text();

    expect(html).toContain(">Your GitHub token</h2>");
    expect(html).toContain("No token connected.");
    expect(html).toMatch(
      /<input(?=[^>]*name="token")(?=[^>]*type="password")[^>]*>/,
    );
    expect(html).toContain("pnpm chat --as");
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
