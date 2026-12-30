import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("/voice (production build)", () => {
  it("serves the voice line, idle, with the button that starts the call", async () => {
    const response = await fetch(`${BASE_URL}/voice`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Voice line · WorkBot</title>");
    expect(html).toContain(">Voice line</h1>");
    expect(html).toContain("Start the call");
    expect(html).toContain("Not in a call");
  });

  it("takes a turn with no Authorization header: no 401, a 503 without a model key", async () => {
    const response = await fetch(`${BASE_URL}/api/voice`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        turns: [{ speaker: "caller", text: "The printer jams." }],
      }),
    });

    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});
