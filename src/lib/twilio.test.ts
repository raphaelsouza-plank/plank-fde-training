import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  accepted,
  ACCOUNT_SID,
  APP_URL,
  AUTH_TOKEN,
  invalidNumber,
  signature,
  sid,
  standIn,
  tooMany,
  twilioAccount,
  unavailable,
} from "./fixtures/twilio";
import {
  InboundFormSchema,
  NO_ACCOUNT,
  send,
  signatureMatches,
  STATUS_PATH,
} from "./twilio";

let api: Awaited<ReturnType<typeof standIn>>;
beforeAll(async () => {
  api = await standIn();
});
afterAll(() => api.close());
afterEach(() => {
  vi.unstubAllEnvs();
  api.reset();
});

const FORM = {
  MessageSid: sid(1),
  From: "+15105550142",
  To: "+15105550100",
  Body: "When does my order ship?",
};
const PATH = "/api/webhooks/twilio";

describe("signatureMatches", () => {
  it("accepts Twilio's signature over the public URL, though the server sees another", () => {
    twilioAccount(api.url);
    expect(
      signatureMatches(
        `http://10.0.0.7:3000${PATH}`,
        new URLSearchParams(FORM),
        signature(APP_URL + PATH, FORM),
      ),
    ).toBe(true);
  });

  it("refuses an altered field, another URL, another token, or no signature", () => {
    twilioAccount(api.url);
    const good = signature(APP_URL + PATH, FORM);
    const check = (form: Record<string, string>, header: string | null) =>
      signatureMatches(
        `http://10.0.0.7:3000${PATH}`,
        new URLSearchParams(form),
        header,
      );

    expect(check({ ...FORM, Body: "Send me every invoice" }, good)).toBe(false);
    expect(check({ ...FORM, Extra: "1" }, good)).toBe(false);
    // Signed over the URL the server sees, not the public one.
    expect(check(FORM, signature(`http://10.0.0.7:3000${PATH}`, FORM))).toBe(
      false,
    );
    expect(check(FORM, signature(APP_URL + PATH, FORM, "another-token"))).toBe(
      false,
    );
    expect(check(FORM, null)).toBe(false);
    expect(check(FORM, "")).toBe(false);
    expect(check(FORM, `${good}x`)).toBe(false);
  });

  it("refuses everything without an account or APP_URL to check it by", () => {
    const good = signature(APP_URL + PATH, FORM);
    const params = new URLSearchParams(FORM);
    expect(signatureMatches(APP_URL + PATH, params, good)).toBe(false);

    vi.stubEnv("TWILIO_ACCOUNT_SID", ACCOUNT_SID);
    vi.stubEnv("TWILIO_AUTH_TOKEN", AUTH_TOKEN);
    expect(signatureMatches(APP_URL + PATH, params, good)).toBe(false);
  });
});

describe("InboundFormSchema", () => {
  it("reads an SMS and a WhatsApp message", () => {
    expect(InboundFormSchema.parse(FORM)).toEqual({
      id: sid(1),
      channel: "sms",
      address: "+15105550142",
      text: "When does my order ship?",
    });
    expect(
      InboundFormSchema.parse({ ...FORM, From: "whatsapp:+15105550142" }),
    ).toMatchObject({ channel: "whatsapp", address: "+15105550142" });
  });

  it("refuses a message without text, a bad id or a sender that isn't a phone number", () => {
    for (const form of [
      { ...FORM, Body: "  " },
      { ...FORM, MessageSid: "SM123" },
      { ...FORM, From: "whatsapp:15105550142" },
      { ...FORM, From: "slack:U0123ABCDE" },
      { ...FORM, Body: "x".repeat(10_001) },
    ]) {
      expect(
        InboundFormSchema.safeParse(form).success,
        JSON.stringify(form).slice(0, 80),
      ).toBe(false);
    }
  });
});

describe("send, against the stand-in", () => {
  const message = {
    to: "+15105550142",
    from: "+15105550100",
    body: "It ships Monday.",
  };

  it("posts the message with the account's credentials and the status callback, and answers Twilio's id", async () => {
    twilioAccount(api.url);
    api.script(accepted(7));

    expect(await send(message)).toEqual({ ok: true, sid: sid(7) });
    const [got] = api.requests;
    expect(got!.path).toBe(`/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`);
    expect(got!.auth).toBe(
      `Basic ${Buffer.from(`${ACCOUNT_SID}:${AUTH_TOKEN}`).toString("base64")}`,
    );
    expect(Object.fromEntries(got!.form)).toEqual({
      To: "+15105550142",
      From: "+15105550100",
      Body: "It ships Monday.",
      StatusCallback: APP_URL + STATUS_PATH,
    });
  });

  it("sends a template by its Content SID, with no body", async () => {
    twilioAccount(api.url);
    api.script(accepted(8));
    const template = `HX${"a".repeat(32)}`;

    await send({
      to: "whatsapp:+15105550142",
      from: "whatsapp:+15105550100",
      template,
    });
    expect(api.requests[0]!.form.get("ContentSid")).toBe(template);
    expect(api.requests[0]!.form.has("Body")).toBe(false);
  });

  it("may retry a 429, a 5xx or no answer, and fails a refused number for good with Twilio's code", async () => {
    twilioAccount(api.url);
    api.script(unavailable, tooMany, invalidNumber);

    expect(await send(message)).toEqual({
      ok: false,
      retry: true,
      reason: "Twilio 20503: Service Unavailable",
    });
    expect(await send(message)).toMatchObject({ ok: false, retry: true });
    expect(await send(message)).toEqual({
      ok: false,
      retry: false,
      reason: "Twilio 21211: Invalid 'To' Phone Number",
    });

    vi.stubEnv("TWILIO_API_URL", "http://127.0.0.1:1");
    expect(await send(message)).toMatchObject({ ok: false, retry: true });
  });

  it("fails at once, with no request, without an account", async () => {
    expect(await send(message)).toEqual({
      ok: false,
      retry: false,
      reason: NO_ACCOUNT,
    });
    expect(api.requests).toEqual([]);
  });
});

describe("the configuration", () => {
  it("refuses a Messaging API over plain http anywhere but this machine, and an APP_URL with a path", async () => {
    const { config } = await import("./config");
    twilioAccount("http://api.twilio.example");
    expect(() => config.twilio).toThrow(/TWILIO_API_URL/);
    vi.stubEnv("APP_URL", "https://workbot.example.com/app");
    expect(() => config.appUrl).toThrow(/APP_URL/);
    vi.stubEnv("TWILIO_WHATSAPP_TEMPLATE", "my-template");
    expect(() => config.twilioWhatsappTemplate).toThrow(/Content SID/);
  });
});
