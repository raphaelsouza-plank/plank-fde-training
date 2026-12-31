import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { sid, twilioAccount, webhook } from "@/lib/fixtures/twilio";
import { listOutbound } from "@/lib/outbound";

import { POST } from "./route";
import { ErrorResponseSchema } from "./types";

const PATH = "/api/webhooks/twilio/status";
const report = (status: string, extra: Record<string, string> = {}) => ({
  MessageSid: sid(9),
  AccountSid: `AC${"0".repeat(32)}`,
  MessageStatus: status,
  To: "+15105550142",
  ...extra,
});

beforeEach(async () => {
  twilioAccount("https://api.twilio.com");
  await query("DELETE FROM outbound");
  await query(
    `INSERT INTO outbound (id, person, channel, address, body, state, provider_id)
     VALUES ($1, 'sms:+15105550142', 'sms', '+15105550142', 'Hi', 'sent', $2)`,
    [sid(1), sid(9)],
  );
});
afterEach(() => vi.unstubAllEnvs());

const stored = async () => (await listOutbound())[0]!;

describe("POST /api/webhooks/twilio/status", () => {
  it("records Twilio's word on the reply it names: 204", async () => {
    const response = await POST(webhook(PATH, report("delivered")));
    expect(response.status).toBe(204);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await stored()).provider_status).toBe("delivered");

    await POST(webhook(PATH, report("failed", { ErrorCode: "30005" })));
    expect(await stored()).toMatchObject({
      provider_status: "failed",
      error: "Twilio 30005",
    });
  });

  it("answers 404 to a report about no reply WorkBot has, such as one before its id is stored, changing nothing", async () => {
    const response = await POST(
      webhook(PATH, { ...report("delivered"), MessageSid: sid(77) }),
    );
    expect(response.status).toBe(404);
    ErrorResponseSchema.parse(await response.json());
    expect((await stored()).provider_status).toBeNull();
  });

  it("changes nothing for an unsigned or altered report: 401", async () => {
    const signed = webhook(PATH, report("delivered"));
    for (const request of [
      webhook(PATH, report("delivered"), false),
      new Request(signed.url, {
        method: "POST",
        headers: signed.headers,
        body: new URLSearchParams(report("failed")).toString(),
      }),
    ]) {
      const response = await POST(request);
      expect(response.status).toBe(401);
      ErrorResponseSchema.parse(await response.json());
    }
    expect((await stored()).provider_status).toBeNull();
  });

  it("answers 400 for a signed form that isn't a status report", async () => {
    const response = await POST(webhook(PATH, report("teleported")));
    expect(response.status).toBe(400);
    ErrorResponseSchema.parse(await response.json());
  });
});
