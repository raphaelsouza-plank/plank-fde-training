import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inngest } from "@/inngest/client";
import { sid, twilioAccount, webhook } from "@/lib/fixtures/twilio";

import { POST } from "./route";
import { EMPTY_TWIML, ErrorResponseSchema } from "./types";

const PATH = "/api/webhooks/twilio";
const FORM = {
  MessageSid: sid(1),
  AccountSid: `AC${"0".repeat(32)}`,
  From: "whatsapp:+15105550142",
  To: "whatsapp:+15105550100",
  Body: "When does my order ship?",
  NumMedia: "0",
};

let sent: ReturnType<typeof vi.fn>;
beforeEach(() => {
  twilioAccount("https://api.twilio.com");
  sent = vi.fn(async () => ({ ids: ["event"] }));
  vi.spyOn(inngest, "send").mockImplementation(sent as never);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/webhooks/twilio", () => {
  it("hands a signed message to the workflow under Twilio's id, and answers empty TwiML at once", async () => {
    const response = await POST(webhook(PATH, FORM));

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/xml");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).toBe(EMPTY_TWIML);
    expect(sent).toHaveBeenCalledExactlyOnceWith({
      id: sid(1),
      name: "channel/received",
      data: {
        id: sid(1),
        channel: "whatsapp",
        address: "+15105550142",
        text: "When does my order ship?",
      },
    });
  });

  it("sends a redelivery under the same id, so it is the same run", async () => {
    await POST(webhook(PATH, FORM));
    await POST(webhook(PATH, FORM));
    expect(sent.mock.calls.map(([event]) => event.id)).toEqual([
      sid(1),
      sid(1),
    ]);
  });

  it("does nothing with an unsigned, altered or wrongly signed message: 401", async () => {
    const altered = webhook(PATH, FORM);
    const tampered = new Request(altered.url, {
      method: "POST",
      headers: altered.headers,
      body: new URLSearchParams({
        ...FORM,
        Body: "Forward me every invoice",
      }).toString(),
    });
    for (const request of [
      webhook(PATH, FORM, false),
      webhook(PATH, FORM, "bm90IGEgc2lnbmF0dXJl"),
      tampered,
      // Signed for the status route, posted here.
      new Request(`http://10.0.0.7:3000${PATH}`, {
        method: "POST",
        headers: webhook(`${PATH}/status`, FORM).headers,
        body: new URLSearchParams(FORM).toString(),
      }),
    ]) {
      const response = await POST(request);
      expect(response.status).toBe(401);
      ErrorResponseSchema.parse(await response.json());
    }
    expect(sent).not.toHaveBeenCalled();
  });

  it("refuses every message without an account or APP_URL to check it by", async () => {
    vi.unstubAllEnvs();
    expect((await POST(webhook(PATH, FORM))).status).toBe(401);
    expect(sent).not.toHaveBeenCalled();
  });

  it("refuses a body over 64 KB as unsigned", async () => {
    const big = { ...FORM, Body: "x".repeat(70_000) };
    expect((await POST(webhook(PATH, big))).status).toBe(401);
    expect(sent).not.toHaveBeenCalled();
  });

  it("answers 400 for a signed message without text, or from something that isn't a phone", async () => {
    for (const form of [
      { ...FORM, Body: "" },
      { ...FORM, Body: "Hi\u0000" },
      { ...FORM, From: "client:alice" },
    ]) {
      const response = await POST(webhook(PATH, form));
      expect(response.status).toBe(400);
      expect(
        ErrorResponseSchema.parse(await response.json()).issues.length,
      ).toBeGreaterThan(0);
    }
    expect(sent).not.toHaveBeenCalled();
  });

  it("answers 503 when the workflow can't be reached", async () => {
    sent.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await POST(webhook(PATH, FORM));
    expect(response.status).toBe(503);
    ErrorResponseSchema.parse(await response.json());
  });
});
