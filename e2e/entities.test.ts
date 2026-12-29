import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
const ACCESS_KEY = inject("accessKey");

/** The generated entities, from their descriptions in content/entities/. */
describe.each([
  {
    plural: "vendors",
    title: "Vendors",
    body: { name: "Lumen Supply", email: "billing@lumen.example" },
  },
  {
    plural: "locations",
    title: "Locations",
    body: { name: "Main yard", address: "1 Quarry Road" },
  },
])("the generated $plural (production build)", ({ plural, title, body }) => {
  const api = `${BASE_URL}/api/admin/${plural}`;
  const post = (data: unknown, authorization = `Bearer ${ACCESS_KEY}`) =>
    fetch(api, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization,
      },
      body: JSON.stringify(data),
    });

  it("creates one through its route, refuses an invalid one, and needs the key", async () => {
    expect((await post(body)).status).toBe(201);
    expect((await post({ ...body, name: "" })).status).toBe(400);
    expect((await post(body, "Bearer wrong")).status).toBe(401);
    const listed = await (
      await fetch(api, { headers: { Authorization: `Bearer ${ACCESS_KEY}` } })
    ).json();
    expect(
      listed[plural].map((record: { name: string }) => record.name),
    ).toContain(body.name);
  });

  it("has an admin page in the sidebar, with its form and the records stored", async () => {
    const response = await fetch(`${BASE_URL}/admin/${plural}`);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain(`<title>${title} · WorkBot</title>`);
    expect(html).toContain(`>${title}</h1>`);
    expect(html).toMatch(/<input[^>]*name="name"/);
    expect(html).toContain(body.name);
    const nav = html.match(/<nav aria-label="Admin">.*?<\/nav>/)?.[0] ?? "";
    expect(nav).toContain(`href="/admin/${plural}"`);
  });
});
