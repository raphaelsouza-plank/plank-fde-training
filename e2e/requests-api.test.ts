import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

const request = { title: "API check", team: "operations" };

function post() {
  return fetch(`${BASE_URL}/api/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
}

describe("/api/requests (production build)", () => {
  it("files a request with no Authorization header", async () => {
    const response = await post();
    expect(response.status).toBe(201);
    expect(response.headers.get("www-authenticate")).toBeNull();
  });

  it("lists requests with no Authorization header", async () => {
    expect((await fetch(`${BASE_URL}/api/requests`)).status).toBe(200);
  });

  it("shows a request filed as the Dashboards form files it on /requests", async () => {
    // The body the form sends once its values pass the intake form's rules.
    const filed = await fetch(`${BASE_URL}/api/requests`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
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
