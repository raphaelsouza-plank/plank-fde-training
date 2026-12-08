import { describe, expect, inject, it } from "vitest";

import { submitRequest } from "./submit-request";

const BASE_URL = inject("baseUrl");

describe("/requests (production build)", () => {
  it("renders the page with a button to the form", async () => {
    const response = await fetch(`${BASE_URL}/requests`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Requests · WorkBot</title>");
    expect(html).toContain(">Requests</h1>");
    expect(html).toMatch(
      /<a[^>]*href="\/requests\/new"[^>]*>.*New request<\/a>/,
    );
  });

  it("lists a submitted request with its priority and status badges", async () => {
    // The e2e server's list is shared with other tests, so use a title no one else does.
    const title = `List check ${crypto.randomUUID().slice(0, 8)}`;
    const submitted = await submitRequest({
      title,
      team: "design",
      priority: "urgent",
    });
    expect(submitted.status).toBe(303);

    const html = await (await fetch(`${BASE_URL}/requests`)).text();
    const row = html.match(
      new RegExp(`<tr[^>]*>(?:(?!</tr>).)*${title}.*?</tr>`),
    )?.[0];

    expect(row).toBeDefined();
    expect(row).toContain(">Design</td>");
    expect(row).toMatch(
      /data-slot="badge" data-variant="destructive"[^>]*>Urgent</,
    );
    expect(row).toMatch(/data-slot="badge" data-variant="default"[^>]*>Open</);
  });

  it("is linked from the header on every page", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/settings`)).text();

    expect(html).toMatch(
      /<nav aria-label="Main"[^>]*>.*href="\/requests"[^>]*>Requests<\/a>.*<\/nav>/,
    );
  });
});
