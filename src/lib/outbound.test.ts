import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { query } from "./db";
import {
  accepted,
  invalidNumber,
  sid,
  standIn,
  tooMany,
  twilioAccount,
  unavailable,
} from "./fixtures/twilio";
import {
  deliver,
  giveUp,
  listOutbound,
  ProviderBusy,
  queue,
  recordStatus,
  repliesLastHour,
} from "./outbound";
import { NO_ACCOUNT } from "./twilio";

let api: Awaited<ReturnType<typeof standIn>>;
beforeAll(async () => {
  api = await standIn();
});
afterAll(() => api.close());
beforeEach(async () => {
  await query("DELETE FROM outbound");
  await query("DELETE FROM channels");
  api.reset();
});
afterEach(() => vi.unstubAllEnvs());

const PHONE = "+15105550142";
/** The customer's number, from content/customers/fieldstone-supply.json. */
const FROM = "+15105550100";
const TEMPLATE = `HX${"b".repeat(32)}`;

/** A sender who last wrote `hoursAgo` hours ago, optionally opted out. */
async function wrote(
  channel: "sms" | "whatsapp",
  hoursAgo: number,
  optedOut = false,
) {
  await query(
    `INSERT INTO channels (channel, address, person, conversation, last_seen, opted_out)
     VALUES ($1, $2, $3, 'chat-1', now() - make_interval(hours => $4), $5)`,
    [channel, PHONE, `${channel}:${PHONE}`, hoursAgo, optedOut],
  );
}

/** A reply to message 1, queued for PHONE. */
async function queued(channel: "sms" | "whatsapp" = "sms") {
  await queue({
    id: sid(1),
    channel,
    address: PHONE,
    body: "It ships Monday.",
  });
}

const row = async () => (await listOutbound())[0]!;

describe("queue", () => {
  it("stores a reply once, for whoever the address belongs to", async () => {
    await query(
      `INSERT INTO channels (channel, address, person, conversation)
       VALUES ('sms', $1, 'user:42', 'chat-1')`,
      [PHONE],
    );
    await queued();
    await queue({ id: sid(1), channel: "sms", address: PHONE, body: "Other" });

    expect(await listOutbound()).toEqual([
      expect.objectContaining({
        id: sid(1),
        person: "user:42",
        body: "It ships Monday.",
        state: "queued",
      }),
    ]);
    expect(await repliesLastHour("sms", PHONE)).toBe(1);
    expect(await repliesLastHour("whatsapp", PHONE)).toBe(0);
  });
});

describe("deliver", () => {
  it("sends a reply and stores Twilio's id; a reply with an id is never sent again", async () => {
    twilioAccount(api.url);
    await wrote("sms", 1);
    await queued();
    api.script(accepted(9), accepted(10));

    expect(await deliver(sid(1))).toEqual({
      state: "sent",
      providerId: sid(9),
      template: false,
    });
    expect(await deliver(sid(1))).toEqual({
      state: "sent",
      providerId: sid(9),
      template: false,
    });
    expect(api.requests).toHaveLength(1);
    expect(Object.fromEntries(api.requests[0]!.form)).toMatchObject({
      To: PHONE,
      From: FROM,
      Body: "It ships Monday.",
    });
    expect(await row()).toMatchObject({
      state: "sent",
      provider_id: sid(9),
      attempts: 1,
      error: null,
    });
  });

  it("records a 503 or a 429 and throws for a retry, which then gets through", async () => {
    twilioAccount(api.url);
    await wrote("sms", 1);
    await queued();
    api.script(unavailable, tooMany, accepted(11));

    await expect(deliver(sid(1))).rejects.toBeInstanceOf(ProviderBusy);
    expect(await row()).toMatchObject({
      state: "retrying",
      error: "Twilio 20503: Service Unavailable",
      attempts: 1,
    });
    await expect(deliver(sid(1))).rejects.toThrow("Twilio 20429");

    expect(await deliver(sid(1))).toMatchObject({ providerId: sid(11) });
    expect(await row()).toMatchObject({
      state: "sent",
      attempts: 3,
      error: null,
    });
  });

  it("fails an invalid number for good, with Twilio's code, and never tries again", async () => {
    twilioAccount(api.url);
    await wrote("sms", 1);
    await queued();
    api.script(invalidNumber, accepted(12));

    const failed = {
      state: "failed",
      error: "Twilio 21211: Invalid 'To' Phone Number",
    };
    expect(await deliver(sid(1))).toEqual(failed);
    expect(await deliver(sid(1))).toEqual(failed);
    expect(api.requests).toHaveLength(1);
    expect(await row()).toMatchObject({ ...failed, attempts: 1 });
  });

  it("fails at once without an account, with no request", async () => {
    await wrote("sms", 1);
    await queued();

    expect(await deliver(sid(1))).toEqual({
      state: "failed",
      error: NO_ACCOUNT,
    });
    expect(await row()).toMatchObject({ state: "failed", error: NO_ACCOUNT });
    expect(api.requests).toEqual([]);
  });

  it("sends nothing, not even a template, to an address that sent STOP", async () => {
    twilioAccount(api.url, TEMPLATE);
    await wrote("whatsapp", 30, true);
    await queued("whatsapp");

    expect(await deliver(sid(1))).toEqual({
      state: "failed",
      error: "the address sent STOP",
    });
    expect(api.requests).toEqual([]);
  });

  it("throws for a reply that doesn't exist", async () => {
    await expect(deliver(sid(404))).rejects.toThrow(/no reply/);
  });
});

describe("deliver on WhatsApp: the 24-hour window", () => {
  it("sends free text within 24 hours of the person's last message", async () => {
    twilioAccount(api.url, TEMPLATE);
    await wrote("whatsapp", 23);
    await queued("whatsapp");
    api.script(accepted(13));

    expect(await deliver(sid(1))).toMatchObject({ template: false });
    expect(Object.fromEntries(api.requests[0]!.form)).toMatchObject({
      To: `whatsapp:${PHONE}`,
      From: `whatsapp:${FROM}`,
      Body: "It ships Monday.",
    });
  });

  it("sends the approved template, with no body, past the window", async () => {
    twilioAccount(api.url, TEMPLATE);
    await wrote("whatsapp", 25);
    await queued("whatsapp");
    api.script(accepted(14));

    expect(await deliver(sid(1))).toEqual({
      state: "sent",
      providerId: sid(14),
      template: true,
    });
    const form = api.requests[0]!.form;
    expect(form.get("ContentSid")).toBe(TEMPLATE);
    expect(form.has("Body")).toBe(false);
    expect((await row()).template).toBe(true);
  });

  it("fails with the reason past the window when no template is configured", async () => {
    twilioAccount(api.url);
    await wrote("whatsapp", 25);
    await queued("whatsapp");

    expect(await deliver(sid(1))).toEqual({
      state: "failed",
      error:
        "outside WhatsApp's 24-hour window, and no approved template is configured",
    });
    expect(api.requests).toEqual([]);
  });

  it("sends nothing to someone who never wrote on WhatsApp, template or not", async () => {
    twilioAccount(api.url, TEMPLATE);
    // They wrote by SMS only: WhatsApp's window is its own.
    await wrote("sms", 1);
    await queued("whatsapp");

    expect(await deliver(sid(1))).toEqual({
      state: "failed",
      error: "the person never wrote on WhatsApp first",
    });
    expect(api.requests).toEqual([]);
  });
});

describe("recordStatus and giveUp", () => {
  it("records Twilio's word, never a status behind the one it has, and its error code", async () => {
    twilioAccount(api.url);
    await wrote("sms", 1);
    await queued();
    api.script(accepted(15));
    await deliver(sid(1));

    const report = (status: string, code?: string) =>
      recordStatus({
        MessageSid: sid(15),
        MessageStatus: status as "sent",
        ErrorCode: code,
      });
    expect(await report("delivered")).toBe(true);
    expect(await report("sent")).toBe(true);
    expect((await row()).provider_status).toBe("delivered");
    expect(await report("read")).toBe(true);
    expect((await row()).provider_status).toBe("read");

    expect(
      await recordStatus({ MessageSid: sid(99), MessageStatus: "failed" }),
    ).toBe(false);
  });

  it("records an undelivered message's error code", async () => {
    twilioAccount(api.url);
    await wrote("sms", 1);
    await queued();
    api.script(accepted(16));
    await deliver(sid(1));

    await recordStatus({
      MessageSid: sid(16),
      MessageStatus: "undelivered",
      ErrorCode: "30007",
    });
    expect(await row()).toMatchObject({
      state: "sent",
      provider_status: "undelivered",
      error: "Twilio 30007",
    });
  });

  it("fails a reply still retrying after the last retry, keeping its error, and leaves a sent one", async () => {
    twilioAccount(api.url);
    await wrote("sms", 1);
    await queued();
    api.script(unavailable);
    await expect(deliver(sid(1))).rejects.toThrow();

    await giveUp(sid(1), "step failed");
    expect(await row()).toMatchObject({
      state: "failed",
      error: "gave up: Twilio 20503: Service Unavailable",
    });

    await queue({ id: sid(2), channel: "sms", address: PHONE, body: "Hi" });
    api.script(accepted(17));
    await deliver(sid(2));
    await giveUp(sid(2), "the memory step failed");
    expect(
      (await listOutbound()).find((reply) => reply.id === sid(2)),
    ).toMatchObject({ state: "sent", error: null });
  });
});
