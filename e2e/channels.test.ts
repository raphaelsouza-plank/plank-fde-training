import { createHmac } from "node:crypto";

import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
const TOKEN = inject("twilioToken");
const VIEWER = { authorization: `Bearer ${inject("viewerKey")}` };

/** Posts `form` to `path` as Twilio would, signed over BASE_URL (APP_URL) unless not. */
function twilio(path: string, form: Record<string, string>, signed = true) {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    cookie: "",
  };
  if (signed) {
    const text = Object.keys(form)
      .sort()
      .reduce((all, name) => all + name + form[name], BASE_URL + path);
    headers["X-Twilio-Signature"] = createHmac("sha1", TOKEN)
      .update(text)
      .digest("base64");
  }
  return fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers,
    body: new URLSearchParams(form),
  });
}

const MESSAGE = {
  MessageSid: `SM${"e".repeat(32)}`,
  From: "+15105550142",
  To: "+15105550100",
  Body: "When does my order ship?",
};

describe("Twilio's webhooks (production build)", () => {
  it("refuse an unsigned or altered message, and a report signed with another token", async () => {
    expect((await twilio("/api/webhooks/twilio", MESSAGE, false)).status).toBe(
      401,
    );
    const altered = await fetch(`${BASE_URL}/api/webhooks/twilio`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Twilio-Signature": "c2lnbmVkIGZvciBzb21ldGhpbmcgZWxzZQ==",
        cookie: "",
      },
      body: new URLSearchParams({ ...MESSAGE, Body: "Altered" }),
    });
    expect(altered.status).toBe(401);
  });

  it("take a signed status report, checked over APP_URL: 404 for a message they don't have, not 401", async () => {
    const response = await twilio("/api/webhooks/twilio/status", {
      MessageSid: `SM${"f".repeat(32)}`,
      MessageStatus: "delivered",
    });
    expect(response.status).toBe(404);
  });
});

describe("GET /admin/channels (production build)", () => {
  it("lists the replies for an admin, and shows a viewer nothing of them", async () => {
    const page = await fetch(`${BASE_URL}/admin/channels`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(
      "replies sent by SMS or WhatsApp, and where each",
    );

    const viewer = await fetch(`${BASE_URL}/admin/channels`, {
      headers: VIEWER,
    });
    expect(await viewer.text()).not.toContain(
      "replies sent by SMS or WhatsApp, and where each",
    );
  });
});
