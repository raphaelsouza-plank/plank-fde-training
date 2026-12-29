import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
function post(body: unknown) {
  return fetch(`${BASE_URL}/api/documents`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function firstIssuePath(response: Response) {
  const body = (await response.json()) as { issues: { path: string[] }[] };
  return body.issues[0]?.path;
}

// None of these checks reaches a model: the e2e server has no paid key, and the body
// is checked first.
describe("/api/documents (production build)", () => {
  it("takes a document with no Authorization header: no 401, a 503 without a model key", async () => {
    const response = await post({
      text: "Invoice 42 from Acme, total 10 USD.",
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 400 for a private URL, before the model", async () => {
    const response = await post({ url: "http://127.0.0.1/" });
    expect(response.status).toBe(400);
    expect(await firstIssuePath(response)).toEqual(["url"]);
  });

  it("answers 400 for empty text, before the model", async () => {
    const response = await post({ text: "" });
    expect(response.status).toBe(400);
    expect(await firstIssuePath(response)).toEqual(["text"]);
  });
});
