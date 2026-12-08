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

  it("filters the list by team and status at its own address", async () => {
    const title = `Filter check ${crypto.randomUUID().slice(0, 8)}`;
    expect((await submitRequest({ title, team: "operations" })).status).toBe(
      303,
    );

    const list = async (query: string) => {
      const response = await fetch(`${BASE_URL}/requests${query}`);
      expect(response.status).toBe(200);
      return response.text();
    };

    expect(await list("?team=operations")).toContain(title);
    expect(await list("?team=operations&status=open")).toContain(title);
    expect(await list("?status=open")).toContain(title);
    expect(await list("?team=design")).not.toContain(title);
    expect(await list("?team=operations&status=done")).not.toContain(title);
  });

  it("shows the filters as rows of links with the current ones marked", async () => {
    const html = await (
      await fetch(`${BASE_URL}/requests?team=product&status=in_progress`)
    ).text();

    expect(html).toMatch(
      /<nav aria-label="Filter by team".*?aria-current="page"[^>]*>Product<.*?<\/nav>/,
    );
    expect(html).toMatch(
      /<nav aria-label="Filter by status".*?aria-current="page"[^>]*>In progress<.*?<\/nav>/,
    );
    expect(html).toContain(
      'href="/requests?team=design&amp;status=in_progress"',
    );
  });

  it("ignores unknown filter values and shows every request", async () => {
    const title = `Unknown filter ${crypto.randomUUID().slice(0, 8)}`;
    await submitRequest({ title, team: "engineering" });

    const response = await fetch(
      `${BASE_URL}/requests?team=marketing&status=archived&sort=title`,
    );
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(title);
    expect(html.match(/aria-current="page"[^>]*>All</g)).toHaveLength(2);
  });

  it("says when no request matches the filters", async () => {
    // Nothing can change a status yet, so no request is ever done.
    const html = await (await fetch(`${BASE_URL}/requests?status=done`)).text();

    expect(html).toContain("No requests match these filters.");
    expect(html).toMatch(/href="\/requests"[^>]*>Show all requests</);
  });

  it("is linked from the header on every page", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/settings`)).text();

    expect(html).toMatch(
      /<nav aria-label="Main"[^>]*>.*href="\/requests"[^>]*>Requests<\/a>.*<\/nav>/,
    );
  });
});
