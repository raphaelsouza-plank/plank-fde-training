import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
const ACCESS_KEY = inject("accessKey");

function post(body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${BASE_URL}/api/documents`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function firstIssuePath(response: Response) {
  const body = (await response.json()) as { issues: { path: string[] }[] };
  return body.issues[0]?.path;
}

// None of these checks reaches the model: the key and the body are checked first.
describe("/api/documents (production build)", () => {
  it("refuses a document without the access key", async () => {
    const response = await post({
      text: "Invoice 42 from Acme, total 10 USD.",
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 400 for a private URL, before the model", async () => {
    const response = await post(
      { url: "http://127.0.0.1/" },
      { Authorization: `Bearer ${ACCESS_KEY}` },
    );
    expect(response.status).toBe(400);
    expect(await firstIssuePath(response)).toEqual(["url"]);
  });

  it("answers 400 for empty text, before the model", async () => {
    const response = await post(
      { text: "" },
      { Authorization: `Bearer ${ACCESS_KEY}` },
    );
    expect(response.status).toBe(400);
    expect(await firstIssuePath(response)).toEqual(["text"]);
  });
});
