import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
const ACCESS_KEY = inject("accessKey");

/** Creates a request through the API and returns its id. */
async function create(fields: Record<string, string>) {
  const response = await fetch(`${BASE_URL}/api/requests`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${ACCESS_KEY}`,
    },
    body: JSON.stringify(fields),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { request: { id: string } }).request.id;
}

describe("/requests/<id> (production build)", () => {
  it("shows the request in full with badges for team, priority and status", async () => {
    const id = await create({
      title: "Detail page check",
      details: "First line\nSecond line",
      team: "operations",
      priority: "urgent",
    });

    const response = await fetch(`${BASE_URL}/requests/${id}`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Detail page check · WorkBot</title>");
    expect(html).toMatch(/<h1[^>]*>Detail page check<\/h1>/);
    expect(html).toMatch(/data-variant="outline"[^>]*>Operations</);
    expect(html).toMatch(/data-variant="destructive"[^>]*>Urgent</);
    expect(html).toMatch(/data-variant="default"[^>]*>Open</);
    expect(html).toContain("First line\nSecond line");
    expect(html).toMatch(/<a[^>]*href="\/requests"[^>]*>.*All requests<\/a>/);
  });

  it("has a Recordings section with the button to attach one, and no recordings yet", async () => {
    const id = await create({ title: "Recordings check", team: "operations" });
    const html = await (await fetch(`${BASE_URL}/requests/${id}`)).text();

    expect(html).toMatch(/<h2[^>]*>Recordings<\/h2>/);
    expect(html).toMatch(/<button[^>]*>Attach a recording<\/button>/);
    expect(html).toMatch(/<input[^>]*type="file"[^>]*accept="video\/\*"/);
    expect(html).not.toContain('aria-label="Timeline"');
  });

  it("shows no Documents section for a request not filed from a document, and lists the finance team", async () => {
    const id = await create({ title: "Pay the copier lease", team: "finance" });
    const html = await (await fetch(`${BASE_URL}/requests/${id}`)).text();

    expect(html).not.toMatch(/<h2[^>]*>Documents<\/h2>/);
    expect(html).toMatch(/>Finance</);
  });

  it("says when a request has no details", async () => {
    const id = await create({ title: "No details", team: "design" });
    const html = await (await fetch(`${BASE_URL}/requests/${id}`)).text();

    expect(html).toContain("No details given.");
  });

  it("answers an unknown id with the not-found page, kept out of search results", async () => {
    const html = await (
      await fetch(`${BASE_URL}/requests/not-a-real-request`)
    ).text();

    // With Cache Components the static shell starts a 200 response first, so the
    // not-found page streams in with noindex instead of a 404 status.
    expect(html).toContain("<title>Page not found · WorkBot</title>");
    expect(html).toContain('<meta name="robots" content="noindex"/>');
    expect(html).not.toContain("No details given.");
  });

  it("is linked from its title on the list", async () => {
    const title = `Linked ${crypto.randomUUID().slice(0, 8)}`;
    const id = await create({ title, team: "product" });
    const html = await (await fetch(`${BASE_URL}/requests`)).text();

    expect(html).toMatch(
      new RegExp(`<a[^>]*href="/requests/${id}"[^>]*>${title}</a>`),
    );
  });
});
