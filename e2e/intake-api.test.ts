import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
const ACCESS_KEY = inject("accessKey");

function post(message: string, headers: Record<string, string> = {}) {
  return fetch(`${BASE_URL}/api/intake`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ message }),
  });
}

// Neither check reaches the model: the key and the message are checked first.
describe("/api/intake (production build)", () => {
  it("refuses a message without the access key", async () => {
    const response = await post("Hi, the printer is jammed again. Thanks!");
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 400 for a message under 10 characters", async () => {
    const response = await post("Help", {
      Authorization: `Bearer ${ACCESS_KEY}`,
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      issues: { path: string[] }[];
    };
    expect(body.issues[0]?.path).toEqual(["message"]);
  });
});
