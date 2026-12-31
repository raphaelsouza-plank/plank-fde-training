import { describe, expect, inject, it } from "vitest";

import { exportSheet } from "@/lib/fixtures/sheets";

const BASE_URL = inject("baseUrl");

describe("GET /admin/sheets (production build)", () => {
  it("shows the upload for an admin and the sheets, none yet", async () => {
    const response = await fetch(`${BASE_URL}/admin/sheets`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Sheets · WorkBot</title>");
    expect(html).toContain(">Sheets</h1>");
    expect(html).toMatch(/<button[^>]*>Upload a sheet<\/button>/);
    const input = html.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? "";
    expect(input).toContain('name="sheet"');
    expect(html).toContain("No sheets yet.");
  });

  it("is in the admin navigation", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/sheets`)).text();
    const nav = html.match(/<nav aria-label="Admin">.*?<\/nav>/)?.[0] ?? "";

    expect(nav).toMatch(/href="\/admin\/sheets"/);
  });

  it("answers an upload over 10 MB with the action's message, not a bare 500", async () => {
    const form = await uploadForm();
    form.append(
      "sheet",
      new File([new Uint8Array(11 * 1024 * 1024)], "big.xlsx"),
    );

    const response = await fetch(`${BASE_URL}/admin/sheets`, {
      method: "POST",
      body: form,
    });
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("big.xlsx: The workbook is over 10 MB.");
  });

  it("gives each uploaded sheet its own page, linked from the list, with a question box", async () => {
    const form = await uploadForm();
    form.append(
      "sheet",
      new File([new Uint8Array(await exportSheet(30))], "orders.xlsx"),
    );
    await fetch(`${BASE_URL}/admin/sheets`, { method: "POST", body: form });

    const list = await (await fetch(`${BASE_URL}/admin/sheets`)).text();
    const href = list.match(/href="(\/admin\/sheets\/[0-9a-f-]{36})"/)?.[1];
    expect(href).toBeDefined();
    const response = await fetch(`${BASE_URL}${href}`);
    // The text as a reader sees it, without React's separators between its parts.
    const html = (await response.text()).replaceAll("<!-- -->", "");

    expect(response.status).toBe(200);
    expect(html).toContain("<title>orders.xlsx · WorkBot</title>");
    expect(html).toContain(">Ask about it</h2>");
    expect(html).toMatch(/<input[^>]*name="question"/);
    expect(html).toContain("30 rows from E2E Admin.");

    // Posted as a browser without JavaScript posts it: the page answers, and the server
    // goes on answering (a bound action here once sent the render into a loop).
    const question = html
      .split("<form")
      .find((form) => form.includes('name="question"'))
      ?.split("</form>")[0];
    expect(question).toBeDefined();
    const asked = new FormData();
    for (const input of question!.matchAll(
      /<input type="hidden" name="([^"]*)"(?: value="([^"]*)")?/g,
    )) {
      asked.append(
        input[1]!,
        (input[2] ?? "").replaceAll("&quot;", '"').replaceAll("&amp;", "&"),
      );
    }
    asked.append("question", "   ");
    const answer = await fetch(`${BASE_URL}${href}`, {
      method: "POST",
      body: asked,
      signal: AbortSignal.timeout(10_000),
    });

    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("Ask a question.");
    expect((await fetch(`${BASE_URL}/api/health`)).status).toBe(200);
  });
});

/** The upload form's hidden fields, as a browser without JavaScript would post them. */
async function uploadForm(): Promise<FormData> {
  const page = await (await fetch(`${BASE_URL}/admin/sheets`)).text();
  const form = new FormData();
  for (const input of page.matchAll(
    /<input type="hidden" name="(\$ACTION[^"]*)"(?: value="([^"]*)")?/g,
  )) {
    form.append(
      input[1]!,
      (input[2] ?? "").replaceAll("&quot;", '"').replaceAll("&amp;", "&"),
    );
  }
  return form;
}
