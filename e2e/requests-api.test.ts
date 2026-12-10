import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
const ACCESS_KEY = inject("accessKey");

const request = { title: "API check", team: "operations" };

function post(headers: Record<string, string>) {
  return fetch(`${BASE_URL}/api/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(request),
  });
}

describe("/api/requests (production build)", () => {
  it("refuses a request without the access key", async () => {
    const response = await post({});
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer realm="chat"',
    );
  });

  it("files a request with the access key", async () => {
    const response = await post({ Authorization: `Bearer ${ACCESS_KEY}` });
    expect(response.status).toBe(201);
  });

  it("lists requests only with the access key", async () => {
    const url = `${BASE_URL}/api/requests`;
    expect((await fetch(url)).status).toBe(401);
    const listed = await fetch(url, {
      headers: { Authorization: `Bearer ${ACCESS_KEY}` },
    });
    expect(listed.status).toBe(200);
  });

  it("shows a request filed as the Dashboards form files it on /requests", async () => {
    // The body the form sends once its values pass the intake form's rules.
    const filed = await fetch(`${BASE_URL}/api/requests`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ACCESS_KEY}`,
      },
      body: JSON.stringify({
        title: "Dashboards form check",
        details: "Filed from a generated form.",
        team: "design",
        priority: "high",
      }),
    });
    expect(filed.status).toBe(201);

    const html = await (await fetch(`${BASE_URL}/requests`)).text();
    expect(html).toContain("Dashboards form check");
  });
});
