import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
const PAGE = `${BASE_URL}/requests/new`;

/**
 * Submits the intake form as a browser without JavaScript would: the page renders
 * hidden fields that identify the Server Action, and they are posted with the fields.
 */
async function submit(fields: Record<string, string>) {
  const html = await (await fetch(PAGE)).text();
  const body = new FormData();
  for (const [, name, value = ""] of html.matchAll(
    /<input type="hidden" name="([^"]+)"(?: value="([^"]*)")?/g,
  )) {
    body.set(name, value.replaceAll("&quot;", '"'));
  }
  for (const [name, value] of Object.entries(fields)) body.set(name, value);

  return fetch(PAGE, { method: "POST", body, redirect: "manual" });
}

describe("/requests/new (production build)", () => {
  it("renders the intake form", async () => {
    const response = await fetch(PAGE);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>New request · WorkBot</title>");
    expect(html).toContain(">New request</h1>");
    for (const field of ["title", "details", "team", "priority"]) {
      expect(html).toContain(`name="${field}"`);
    }
    expect(html).toContain(">Submit request</button>");
  });

  it("answers an invalid submit with field errors", async () => {
    const response = await submit({ title: " ", team: "", priority: "low" });
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('id="title-error"');
    expect(html).toContain("Title is required.");
    expect(html).toContain("Choose a team.");
  });

  it("redirects a valid submit to the list", async () => {
    const response = await submit({
      title: "Fix the login page",
      details: "It times out.",
      team: "engineering",
      priority: "high",
    });

    expect(response.status).toBe(303);
    expect(
      new URL(response.headers.get("location") ?? "", BASE_URL).pathname,
    ).toBe("/requests");
  });
});
