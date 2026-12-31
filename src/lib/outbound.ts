import "server-only";

import { z } from "zod";

import { config } from "./config.ts";
import { customer } from "./customer.ts";
import { query } from "./db.ts";
import { DEFAULTS, resolve } from "./settings.ts";
import { MessageSidSchema, NO_ACCOUNT, send, type Outgoing } from "./twilio.ts";

/**
 * The replies WorkBot sends by SMS and WhatsApp, one row each in `outbound`, keyed by
 * Twilio's id of the message it answers. `queue` stores a reply, `deliver` sends it
 * through Twilio once, and `recordStatus` keeps Twilio's later word on it, so
 * /admin/channels shows where each one stands.
 *
 * `deliver` never sends a reply that has Twilio's id again. It stores the id in the
 * statement right after the send, which keeps small, but doesn't close, the window in
 * which a crash after Twilio accepted a message would send it twice on a retry.
 */

/** The channels a reply goes out by. */
export const OUTBOUND_CHANNELS = ["sms", "whatsapp"] as const;
export type OutboundChannel = (typeof OUTBOUND_CHANNELS)[number];

/** Where a reply stands on WorkBot's side. */
export const OUTBOUND_STATES = [
  "queued",
  "sent",
  "retrying",
  "failed",
] as const;
export type OutboundState = (typeof OUTBOUND_STATES)[number];

/** Replies one address gets in any hour, at most: past it, messages go unanswered. */
export const REPLIES_PER_HOUR = 10;

/** How long after a person's last message WhatsApp lets a reply go as free text. */
export const WHATSAPP_WINDOW_HOURS = 24;

/** The number replies go out from: the customer's phone setting, or null. */
const PHONE = resolve(DEFAULTS, customer.settings, { routes: null }).phone;

/** A stored reply, as /admin/channels lists it. */
export type Outbound = {
  id: string;
  person: string;
  channel: OutboundChannel;
  address: string;
  body: string;
  state: OutboundState;
  provider_id: string | null;
  provider_status: string | null;
  template: boolean;
  error: string | null;
  attempts: number;
  created_at: Date;
  updated_at: Date;
};

/**
 * Queues `reply`, the answer to Twilio's message `id`, for `address` on `channel`. Its
 * person is whoever the address belongs to now (`channels`), else the address's own.
 * A reply already queued for `id` stays as it is, so a run that repeats queues it once.
 */
export async function queue(reply: {
  id: string;
  channel: OutboundChannel;
  address: string;
  body: string;
}): Promise<void> {
  await query(
    `INSERT INTO outbound (id, person, channel, address, body)
     VALUES ($1,
       coalesce(
         (SELECT person FROM channels WHERE channel = $2 AND address = $3),
         $2 || ':' || $3),
       $2, $3, $4)
     ON CONFLICT (tenant, id) DO NOTHING`,
    [reply.id, reply.channel, reply.address, reply.body],
  );
}

/** How many replies `address` on `channel` was sent, or queued, in the last hour. */
export async function repliesLastHour(
  channel: OutboundChannel,
  address: string,
): Promise<number> {
  const [row] = await query<{ count: number }>(
    `SELECT count(*)::int AS count FROM outbound
     WHERE channel = $1 AND address = $2 AND created_at > now() - interval '1 hour'`,
    [channel, address],
  );
  return row!.count;
}

/** A send that a 429 or a 5xx stopped: thrown, so the workflow's step retries it. */
export class ProviderBusy extends Error {}

/** What `deliver` came to: sent, with Twilio's id, or failed for good, and why. */
export type Delivered =
  | { state: "sent"; providerId: string; template: boolean }
  | { state: "failed"; error: string };

/** Marks reply `id` failed for good with `error`. */
async function fail(id: string, error: string, attempted = false) {
  await query(
    `UPDATE outbound SET state = 'failed', error = $2,
       attempts = attempts + $3, updated_at = now()
     WHERE id = $1`,
    [id, error, attempted ? 1 : 0],
  );
  return { state: "failed" as const, error };
}

/**
 * Sends reply `id` through Twilio, once:
 *
 * - one that has Twilio's id is never sent again, and one that failed for good stays so;
 * - without a Twilio account it fails at once with NO_ACCOUNT, and to an address that
 *   sent STOP it is never sent, not even as a template;
 * - on WhatsApp it goes as free text only within WHATSAPP_WINDOW_HOURS of the person's
 *   last message; past that, as the approved template, or it fails with that reason;
 *   to someone who never wrote, it fails;
 * - a 429 or a 5xx is recorded (retrying, with Twilio's code) and thrown as
 *   ProviderBusy, for a retry; any other refusal fails for good, with Twilio's code.
 *
 * Throws when there is no reply `id`.
 */
export async function deliver(id: string): Promise<Delivered> {
  const [row] = await query<
    Outbound & { wrote: boolean; in_window: boolean; opted_out: boolean }
  >(
    `SELECT o.*, c.last_seen IS NOT NULL AS wrote,
       coalesce(c.last_seen > now() - make_interval(hours => $2), false) AS in_window,
       coalesce(c.opted_out, false) AS opted_out
     FROM outbound o
     LEFT JOIN channels c ON c.channel = o.channel AND c.address = o.address
     WHERE o.id = $1`,
    [id, WHATSAPP_WINDOW_HOURS],
  );
  if (!row) throw new Error(`There is no reply ${id} to send.`);
  if (row.provider_id) {
    return {
      state: "sent",
      providerId: row.provider_id,
      template: row.template,
    };
  }
  if (row.state === "failed") return { state: "failed", error: row.error! };
  if (!config.twilio) return fail(id, NO_ACCOUNT);
  if (row.opted_out) return fail(id, "the address sent STOP");
  if (!PHONE) return fail(id, "the customer has no phone number to send from");

  let message: Outgoing = { to: row.address, from: PHONE, body: row.body };
  if (row.channel === "whatsapp") {
    const to = `whatsapp:${row.address}`;
    const from = `whatsapp:${PHONE}`;
    if (!row.wrote) {
      return fail(id, "the person never wrote on WhatsApp first");
    } else if (row.in_window) {
      message = { to, from, body: row.body };
    } else if (config.twilioWhatsappTemplate) {
      message = { to, from, template: config.twilioWhatsappTemplate };
    } else {
      return fail(
        id,
        `outside WhatsApp's ${WHATSAPP_WINDOW_HOURS}-hour window, and no approved template is configured`,
      );
    }
  }

  const sent = await send(message);
  if (sent.ok) {
    // The next statement after the send: the window for a second send stays small.
    await query(
      `UPDATE outbound SET state = 'sent', provider_id = $2, template = $3,
         error = NULL, attempts = attempts + 1, updated_at = now()
       WHERE id = $1`,
      [id, sent.sid, "template" in message],
    );
    return {
      state: "sent",
      providerId: sent.sid,
      template: "template" in message,
    };
  }
  if (sent.retry) {
    await query(
      `UPDATE outbound SET state = 'retrying', error = $2,
         attempts = attempts + 1, updated_at = now()
       WHERE id = $1`,
      [id, sent.reason],
    );
    throw new ProviderBusy(sent.reason);
  }
  return fail(id, sent.reason, true);
}

/**
 * After the workflow's last retry: reply `id`, unless Twilio took it, fails for good,
 * keeping the last error it met.
 */
export async function giveUp(id: string, error: string): Promise<void> {
  await query(
    `UPDATE outbound SET state = 'failed',
       error = 'gave up: ' || coalesce(error, $2), updated_at = now()
     WHERE id = $1 AND provider_id IS NULL AND state <> 'failed'`,
    [id, error],
  );
}

/**
 * Twilio's word on a message, in the order a message goes through them: a later report
 * never replaces a further one (`sent` arriving after `delivered`).
 */
const STATUS_ORDER = {
  accepted: 0,
  scheduled: 0,
  queued: 1,
  sending: 2,
  sent: 3,
  delivered: 4,
  undelivered: 4,
  failed: 4,
  canceled: 4,
  read: 5,
} as const;

/** The status report Twilio sends to STATUS_PATH, the fields WorkBot reads. */
export const StatusReportSchema = z.object({
  MessageSid: MessageSidSchema,
  MessageStatus: z.enum(
    Object.keys(STATUS_ORDER) as [keyof typeof STATUS_ORDER],
  ),
  ErrorCode: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional(),
});
export type StatusReport = z.infer<typeof StatusReportSchema>;

/**
 * Records Twilio's word on the message it gave the id `MessageSid`, with its error code
 * when it names one, unless a further status is already recorded. Answers whether a
 * reply has that id.
 */
export async function recordStatus(report: StatusReport): Promise<boolean> {
  const rows = await query(
    `UPDATE outbound SET
       provider_status = CASE
         WHEN coalesce(($3::jsonb ->> provider_status)::int, -1) <= $4
         THEN $2 ELSE provider_status END,
       error = CASE WHEN $5::text IS NULL THEN error ELSE 'Twilio ' || $5 END,
       updated_at = now()
     WHERE provider_id = $1
     RETURNING 1`,
    [
      report.MessageSid,
      report.MessageStatus,
      JSON.stringify(STATUS_ORDER),
      STATUS_ORDER[report.MessageStatus],
      report.ErrorCode ?? null,
    ],
  );
  return rows.length > 0;
}

/** The newest `limit` replies, newest first. */
export async function listOutbound(limit = 100): Promise<Outbound[]> {
  return query<Outbound>(
    `SELECT * FROM outbound ORDER BY created_at DESC, id LIMIT $1`,
    [limit],
  );
}
