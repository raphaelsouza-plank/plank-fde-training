import "server-only";

import { createHmac } from "node:crypto";

import { z } from "zod";

import { config } from "./config.ts";
import { NO_STORE } from "./api-lock.ts";
import { MessageTextSchema } from "./channel-names.ts";
import { readBytes, safeEqual } from "./http.ts";
import { PhoneSchema } from "./settings.ts";

/**
 * Twilio, for SMS and WhatsApp: the check of the signature on each webhook, and the one
 * send through the Messaging API. Written on fetch and node:crypto, without Twilio's
 * package. The account, its API host (TWILIO_API_URL: a regional host, or a stand-in
 * in the tests) and the public address (APP_URL) come from config.
 */

/** What a send is told when there is no account: it fails at once, for good. */
export const NO_ACCOUNT = "no Twilio account is configured";

/** The path Twilio reports each message's status to (/api/webhooks/twilio/status). */
export const STATUS_PATH = "/api/webhooks/twilio/status";

/** How long a send waits for the Messaging API. */
const SEND_TIMEOUT_MS = 15_000;

/**
 * True when `header`, X-Twilio-Signature, is Twilio's signature of the request it came
 * on: the base64 HMAC-SHA1, under the account's auth token, of the URL Twilio called
 * followed by each form parameter's name and value, sorted by name. The URL is the
 * public one, APP_URL with the request's path and query, since behind a proxy the
 * server sees another. False without an account, APP_URL or a header, and for any
 * header that doesn't match, compared in constant time.
 */
export function signatureMatches(
  requestUrl: string,
  params: URLSearchParams,
  header: string | null,
): boolean {
  const account = config.twilio;
  const appUrl = config.appUrl;
  if (!account || !appUrl || !header) return false;
  const { pathname, search } = new URL(requestUrl);
  const signed = [...params]
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : 1))
    .reduce(
      (text, [name, value]) => text + name + value,
      appUrl + pathname + search,
    );
  return safeEqual(
    header,
    createHmac("sha1", account.authToken).update(signed).digest("base64"),
  );
}

/** The most bytes a webhook's form may have: Twilio's fields and a message's text. */
const MAX_WEBHOOK_BYTES = 64 * 1024;

/**
 * The form of a webhook request, when Twilio signed it (`signatureMatches`); null for
 * one unsigned, altered, too big to check, or with no account or APP_URL to check it by.
 */
export async function readSigned(
  request: Request,
): Promise<URLSearchParams | null> {
  const body = await readBytes(request, MAX_WEBHOOK_BYTES);
  if (body === null) return null;
  const params = new URLSearchParams(body.toString("utf8"));
  return signatureMatches(
    request.url,
    params,
    request.headers.get("X-Twilio-Signature"),
  )
    ? params
    : null;
}

/** The 401 a webhook answers when `readSigned` finds no signed form; nothing was done. */
export function unsigned(): Response {
  return Response.json(
    { error: "The request isn't signed by the Twilio account.", issues: [] },
    { status: 401, headers: NO_STORE },
  );
}

/** The channels Twilio carries for WorkBot. */
export const TWILIO_CHANNELS = ["sms", "whatsapp"] as const;

/** Twilio's id of a message: SM (or MM, with media) and 32 hex digits. */
export const MessageSidSchema = z.string().regex(/^(SM|MM)[0-9a-f]{32}$/);

/**
 * A message someone sent the customer's number, as WorkBot keeps it: Twilio's id, the
 * channel, the sender's number in E.164 form and the text, as any channel's is checked.
 */
export const InboundSchema = z.object({
  id: MessageSidSchema,
  channel: z.enum(TWILIO_CHANNELS),
  address: PhoneSchema,
  text: MessageTextSchema,
});
export type Inbound = z.infer<typeof InboundSchema>;

/**
 * Twilio's webhook form, read into an Inbound: WhatsApp when From starts `whatsapp:`,
 * else SMS. A message without text, such as a picture alone, doesn't parse.
 */
export const InboundFormSchema = z
  .object({
    MessageSid: z.string(),
    From: z.string(),
    Body: z.string(),
  })
  .transform(({ MessageSid, From, Body }) => ({
    id: MessageSid,
    channel: From.startsWith("whatsapp:") ? "whatsapp" : "sms",
    address: From.replace(/^whatsapp:/, ""),
    text: Body,
  }))
  .pipe(InboundSchema);

/**
 * A message to send: to and from a phone number in E.164 form, prefixed with
 * `whatsapp:` on WhatsApp, and either a body or an approved template's Content SID.
 */
export type Outgoing = { to: string; from: string } & (
  { body: string } | { template: string }
);

/**
 * What a send came to: Twilio's id for the message, or why it failed and whether a
 * retry may get through (a 429, a 5xx or no answer at all).
 */
export type Sent =
  { ok: true; sid: string } | { ok: false; retry: boolean; reason: string };

/** Twilio's answer to a send: the message's id, or its error code and message. */
const AcceptedSchema = z.object({ sid: MessageSidSchema });
const RefusedSchema = z.object({
  code: z.number().int().nullish(),
  message: z.string().nullish(),
});

/**
 * Sends `message` through the Messaging API, asking Twilio to report its status to
 * STATUS_PATH on APP_URL. Without an account, or without APP_URL, it fails for good
 * before any request. A 429, a 5xx, a timeout or a network error may pass on a retry;
 * any other answer that isn't a message id fails for good, with Twilio's code.
 */
export async function send(message: Outgoing): Promise<Sent> {
  const account = config.twilio;
  if (!account) return { ok: false, retry: false, reason: NO_ACCOUNT };
  const appUrl = config.appUrl;
  if (!appUrl) {
    return {
      ok: false,
      retry: false,
      reason: "APP_URL isn't set, so Twilio has nowhere to report the status",
    };
  }
  const form = new URLSearchParams({
    To: message.to,
    From: message.from,
    StatusCallback: appUrl + STATUS_PATH,
    ...("body" in message
      ? { Body: message.body }
      : { ContentSid: message.template }),
  });
  let response: Response;
  try {
    response = await fetch(
      `${account.apiUrl}/2010-04-01/Accounts/${account.accountSid}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${account.accountSid}:${account.authToken}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      },
    );
  } catch (error) {
    return { ok: false, retry: true, reason: `Twilio didn't answer: ${error}` };
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) {
    const accepted = AcceptedSchema.safeParse(body);
    if (accepted.success) return { ok: true, sid: accepted.data.sid };
    return {
      ok: false,
      retry: false,
      reason: `Twilio answered ${response.status} without a message id`,
    };
  }
  const refused = RefusedSchema.safeParse(body);
  const { code, message: text } = refused.success ? refused.data : {};
  return {
    ok: false,
    retry: response.status === 429 || response.status >= 500,
    reason: `Twilio ${code ?? response.status}: ${text ?? "no message"}`,
  };
}
