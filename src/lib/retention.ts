import { query } from "./db.ts";
import { type Settings } from "./settings.ts";

/**
 * Deletes what has outlived its retention window (`retention` in the settings, in days):
 * traces, cache reads and sync log entries by their time, every session past its
 * expiry, and the original of each document whose run ended (stored, rejected, expired
 * or failed) longer ago than its window, keeping the row, its record and its request.
 * A document still in its run keeps its original, however old. The app queries as
 * workbot_app for one tenant (src/lib/db.ts), so only that tenant's rows go. Each
 * statement deletes only what is past its window, so a second run deletes nothing.
 * Returns how many rows each one changed.
 */
export async function purge(retention: Settings["retention"]) {
  const older = (column: string) =>
    `${column} < now() - make_interval(days => $1::int)`;
  const count = async (sql: string, params: unknown[] = []) =>
    (await query(`${sql} RETURNING 1`, params)).length;
  return {
    traces: await count(`DELETE FROM traces WHERE ${older("time")}`, [
      retention.traces,
    ]),
    cacheReads: await count(`DELETE FROM cache_reads WHERE ${older("time")}`, [
      retention.cacheReads,
    ]),
    syncLog: await count(`DELETE FROM sync_log WHERE ${older("time")}`, [
      retention.syncLog,
    ]),
    sessions: await count(`DELETE FROM sessions WHERE expires_at <= now()`),
    documents: await count(
      `UPDATE inbox SET bytes = NULL
       WHERE bytes IS NOT NULL
         AND status IN ('stored', 'rejected', 'expired', 'failed')
         AND ${older("updated_at")}`,
      [retention.documents],
    ),
  };
}
