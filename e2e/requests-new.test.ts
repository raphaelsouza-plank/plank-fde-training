import { describe, expect, inject, it } from "vitest";

import { NEW_REQUEST_URL, submitRequest as submit } from "./submit-request";

const BASE_URL = inject("baseUrl");
const PAGE = NEW_REQUEST_URL;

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

  it("offers to file the request from a document: a PDF, an image, a Word document or a workbook", async () => {
    const html = await (await fetch(PAGE)).text();

    expect(html).toMatch(/<button[^>]*>File it from a document<\/button>/);
    const input = html.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? "";
    expect(input).toContain('name="document"');
    expect(input).toContain('accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx"');
    for (const team of ["Finance", "Support"]) {
      expect(html).toContain(`>${team}</option>`);
    }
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
