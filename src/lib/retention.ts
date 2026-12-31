import { query } from "./db.ts";
import { ENDED_STATUSES } from "./inbox.ts";
import { type Settings } from "./settings.ts";

/** Each count purge returns, and the part of its statement it counts. */
const PARTS = {
  traces: "traces",
  cacheReads: "cache_reads",
  syncLog: "sync_log",
  sessions: "sessions",
  documents: "documents",
  sheets: "sheets",
  conversations: "conversations",
  channels: "channels",
  linkCodes: "link_codes",
  outbound: "outbound",
  chatState: "chat_state",
} as const;

/**
 * Deletes what has outlived its retention window (`retention` in the settings, in days):
 * traces, cache reads and sync log entries by their time, every session past its
 * expiry, and the original of each document whose run ended (`ENDED_STATUSES`) longer
 * ago than its window, keeping the row, its record and its request, and each uploaded
 * sheet (file, columns, totals) older than its window, and each conversation whose last
 * message is older than its window, with each sender on a channel whose last write is
 * older than the same window (but one that sent STOP, kept until START so it stays
 * silent), each reply sent by SMS or WhatsApp queued longer ago
 * than the same window, every link code past its expiry, and the Slack bot's state past
 * its expiry, with each thread it follows idle longer than the conversations window. A document still
 * in its run keeps its original, however old. The app queries as workbot_app for one
 * tenant (src/lib/db.ts), so only that tenant's rows go. One statement, so one round
 * trip and one snapshot; each part takes only what is past its window, so a second run
 * deletes nothing. Returns how many rows each part changed.
 */
export async function purge(
  retention: Settings["retention"],
): Promise<Record<keyof typeof PARTS, number>> {
  const older = (column: string, param: number) =>
    `${column} < now() - make_interval(days => $${param}::int)`;
  const [counts] = await query<Record<keyof typeof PARTS, number>>(
    `WITH traces AS (DELETE FROM traces WHERE ${older("time", 1)} RETURNING 1),
       cache_reads AS (DELETE FROM cache_reads WHERE ${older("time", 2)} RETURNING 1),
       sync_log AS (DELETE FROM sync_log WHERE ${older("time", 3)} RETURNING 1),
       sessions AS (DELETE FROM sessions WHERE expires_at <= now() RETURNING 1),
       documents AS (
         UPDATE inbox SET bytes = NULL
         WHERE bytes IS NOT NULL AND status = ANY($5) AND ${older("updated_at", 4)}
         RETURNING 1),
       sheets AS (DELETE FROM sheets WHERE ${older("created_at", 6)} RETURNING 1),
       conversations AS (
         DELETE FROM conversations WHERE ${older("updated_at", 7)} RETURNING 1),
       channels AS (
         DELETE FROM channels
         WHERE NOT opted_out AND ${older("last_seen", 7)} RETURNING 1),
       link_codes AS (DELETE FROM link_codes WHERE expires_at <= now() RETURNING 1),
       outbound AS (
         DELETE FROM outbound WHERE ${older("created_at", 7)} RETURNING 1),
       chat_state AS (
         DELETE FROM chat_state
         WHERE expires_at <= now()
            OR (kind = 'subscription' AND ${older("updated_at", 7)})
         RETURNING 1)
     SELECT ${Object.entries(PARTS)
       .map(
         ([name, part]) => `(SELECT count(*)::int FROM ${part}) AS "${name}"`,
       )
       .join(", ")}`,
    [
      retention.traces,
      retention.cacheReads,
      retention.syncLog,
      retention.documents,
      [...ENDED_STATUSES],
      retention.sheets,
      retention.conversations,
    ],
  );
  return counts!;
}
