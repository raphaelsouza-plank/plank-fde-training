import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { vi } from "vitest";

/**
 * A stand-in for Twilio's Messaging API, on this machine, for tests: an HTTP server on
 * 127.0.0.1 that answers each send with the next scripted response (a message id, a 503,
 * an invalid number) and keeps every request it got. `twilioAccount` points WorkBot at
 * it through TWILIO_API_URL, as a regional host would be, with a fake account and
 * APP_URL. Nothing here reaches Twilio.
 */

export const ACCOUNT_SID = `AC${"0".repeat(32)}`;
export const AUTH_TOKEN = "twilio-test-token";
export const APP_URL = "https://workbot.example.com";

/** A response the stand-in gives: an HTTP status and Twilio's JSON body. */
export type Scripted = { status: number; body: Record<string, unknown> };

/** Twilio's id of message `n`: SM and 32 hex digits. */
export const sid = (n: number) => `SM${n.toString(16).padStart(32, "0")}`;

/** Twilio accepted the message, as message `n`. */
export const accepted = (n: number): Scripted => ({
  status: 201,
  body: { sid: sid(n), status: "queued" },
});
/** Twilio is busy: a 503. */
export const unavailable: Scripted = {
  status: 503,
  body: { code: 20503, message: "Service Unavailable" },
};
/** Twilio is rate limiting: a 429. */
export const tooMany: Scripted = {
  status: 429,
  body: { code: 20429, message: "Too Many Requests" },
};
/** Twilio refused the number, for good. */
export const invalidNumber: Scripted = {
  status: 400,
  body: { code: 21211, message: "Invalid 'To' Phone Number" },
};

/** A request the stand-in got: its path, Authorization header and form. */
export type Got = { path: string; auth: string; form: URLSearchParams };

/**
 * Starts the stand-in. `script` queues responses, given in order; a send with nothing
 * scripted gets a 500. `reset` forgets the requests and what is still scripted, and
 * `close` stops it.
 */
export async function standIn() {
  const responses: Scripted[] = [];
  const requests: Got[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      requests.push({
        path: request.url ?? "",
        auth: request.headers.authorization ?? "",
        form: new URLSearchParams(body),
      });
      const next = responses.shift() ?? {
        status: 500,
        body: { code: 20500, message: "Nothing scripted" },
      };
      response.writeHead(next.status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(next.body));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    script: (...next: Scripted[]) => responses.push(...next),
    reset: () => {
      responses.length = 0;
      requests.length = 0;
    },
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

/**
 * Sets the environment of an account whose Messaging API is `apiUrl`, the stand-in;
 * vi.unstubAllEnvs undoes it.
 */
export function twilioAccount(apiUrl: string, template?: string) {
  vi.stubEnv("TWILIO_ACCOUNT_SID", ACCOUNT_SID);
  vi.stubEnv("TWILIO_AUTH_TOKEN", AUTH_TOKEN);
  vi.stubEnv("TWILIO_API_URL", apiUrl);
  vi.stubEnv("APP_URL", APP_URL);
  if (template) vi.stubEnv("TWILIO_WHATSAPP_TEMPLATE", template);
}

/** Twilio's signature of `form` posted to `url`, as X-Twilio-Signature carries it. */
export function signature(
  url: string,
  form: Record<string, string>,
  token = AUTH_TOKEN,
) {
  const signed = Object.keys(form)
    .sort()
    .reduce((text, name) => text + name + form[name], url);
  return createHmac("sha1", token).update(signed).digest("base64");
}

/**
 * A webhook request as Twilio posts it: `form` to `path`, signed over the public URL
 * (APP_URL), while the server sees another host, as behind a proxy. `sign` false sends
 * no signature; a string sends that one.
 */
export function webhook(
  path: string,
  form: Record<string, string>,
  sign: boolean | string = true,
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (sign !== false) {
    headers["X-Twilio-Signature"] =
      typeof sign === "string" ? sign : signature(APP_URL + path, form);
  }
  return new Request(`http://10.0.0.7:3000${path}`, {
    method: "POST",
    headers,
    body: new URLSearchParams(form).toString(),
  });
}
