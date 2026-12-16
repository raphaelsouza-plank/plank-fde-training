import { describe, expect, inject, it } from "vitest";

import { submitRequest } from "./submit-request";

const BASE_URL = inject("baseUrl");

describe("GET /admin (production build)", () => {
  it("returns 200 with the admin overview", async () => {
    const response = await fetch(`${BASE_URL}/admin`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Admin · WorkBot</title>");
    expect(html).toContain(">Overview</h1>");
  });

  it("has a side navigation with Overview marked as the current page", async () => {
    const html = await (await fetch(`${BASE_URL}/admin`)).text();
    // The layout may send its unmarked fallback nav first, then the marked one as the
    // pathname resolves (as /admin/settings does): check the nav the page ends with.
    const navs = [...html.matchAll(/<nav aria-label="Admin">.*?<\/nav>/g)].map(
      (match) => match[0],
    );
    const nav = navs.at(-1);

    expect(nav).toBeDefined();
    // Attribute order differs between renderers, so look ahead for both.
    expect(nav).toMatch(
      /<a(?=[^>]*href="\/admin")(?=[^>]*aria-current="page")[^>]*>/,
    );
    expect(nav?.match(/aria-current="page"/g)).toHaveLength(1);
    expect(nav).toContain('href="/requests"');
    expect(nav).toContain('href="/admin/settings"');
  });
});

describe("the /admin overview (production build)", () => {
  it("shows a card per status and a just-submitted request among the latest", async () => {
    // The e2e server's list is shared with other tests, so use a title no one else does.
    const title = `Overview check ${crypto.randomUUID().slice(0, 8)}`;
    expect((await submitRequest({ title, team: "product" })).status).toBe(303);

    const html = await (await fetch(`${BASE_URL}/admin`)).text();
    const counts = Object.fromEntries(
      [
        ...html.matchAll(
          /data-status="([a-z_]+)".*?data-slot="card-title"[^>]*>(\d+)</g,
        ),
      ].map(([, status, count]) => [status, Number(count)]),
    );

    expect(Object.keys(counts)).toEqual(["open", "in_progress", "done"]);
    expect(counts.open).toBeGreaterThanOrEqual(1);
    expect(html).toContain(">Latest requests</h2>");
    expect(html).toMatch(new RegExp(`<a[^>]*>${title}</a>`));
    expect(
      html.match(/<tr[^>]*data-slot="table-row"/g)?.length,
    ).toBeLessThanOrEqual(
      1 + 5, // the header row plus at most 5 requests
    );
  });
});
