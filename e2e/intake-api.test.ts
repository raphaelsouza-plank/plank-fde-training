import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
function post(message: string) {
  return fetch(`${BASE_URL}/api/intake`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
}

// No check reaches a model: the e2e server has no paid key, and the message is
// checked first.
describe("/api/intake (production build)", () => {
  it("takes a message with no Authorization header: no 401, a 503 without a model key", async () => {
    const response = await post("Hi, the printer is jammed again. Thanks!");
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 400 for a message under 10 characters", async () => {
    const response = await post("Help");
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      issues: { path: string[] }[];
    };
    expect(body.issues[0]?.path).toEqual(["message"]);
  });
});
