import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

import { config } from "@/lib/config";
import { query } from "@/lib/db";
import { check, record, type Limit } from "@/lib/rate-limit";

/**
 * Who may use the web chat, until it has signed-in users: callers who send the shared
 * secret (CHAT_API_SECRET), each client IP at most CHAT_REQUESTS_PER_HOUR times an hour.
 */

/** Chat requests one client IP can make in any hour. */
export const CHAT_REQUESTS_PER_HOUR = 10;

/** Chat messages one browser can send in any 5 minutes, checked before the hour. */
export const CHAT_BURST: Limit = { limit: 20, per: 5 * 60_000 };

/**
 * A chat message's place in its browser's burst limit, CHAT_BURST, keyed by the visitor
 * id, else the IP, in memory: peek before anything is written, as `peekChatRequest`
 * does for the hour, and count once the message is served, so a message refused here or
 * by the hourly budget isn't counted. A guard against bursts, not abuse: a new cookie is
 * a new bucket, and the hourly budget per IP, in the database, is the backstop.
 */
export function peekChatBurst(
  visitor: string | undefined,
  ip: string,
): ChatQuota {
  return check(visitor ?? ip, CHAT_BURST);
}

/** Counts a served chat message against its browser's burst limit. */
export function countChatBurst(visitor: string | undefined, ip: string) {
  record(visitor ?? ip);
}

export type ChatAccess = "allowed" | "unauthorized" | "unconfigured";

/** The SHA-256 digest, so values of any length compare in constant time. */
function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * Whether a request with this Authorization header may chat: `allowed` with
 * `Bearer <CHAT_API_SECRET>`, compared in constant time, and `unauthorized` without it.
 * With no secret set, the chat is `allowed` on a local development server and
 * `unconfigured` anywhere else, so a deployment can't be left open by mistake.
 */
export function checkChatAccess(authorization: string | null): ChatAccess {
  const secret = config.chatApiSecret;
  if (!secret) {
    return config.isLocalDevelopment ? "allowed" : "unconfigured";
  }
  const match = /^Bearer[ ]+(.+)$/i.exec(authorization?.trim() ?? "");
  if (!match) return "unauthorized";
  return timingSafeEqual(digest(match[1]!), digest(secret))
    ? "allowed"
    : "unauthorized";
}

/**
 * The client's IP. On Vercel, the first `x-forwarded-for` entry: Vercel's edge sets the
 * header itself, so a caller can't fake it. Elsewhere a proxy may only append to it, so
 * the caller could pick the first entry; there only `x-real-ip` is used. Without either,
 * "unknown", which then shares one limit.
 */
export function clientIp(headers: Headers): string {
  const forwarded = config.isVercel
    ? headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    : undefined;
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}

export type ChatQuota =
  { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Whether `ip` has a request left this hour, without counting one: a route checks it
 * before costly work, and counts the request with takeChatRequest only once it serves.
 */
export async function peekChatRequest(ip: string): Promise<ChatQuota> {
  const [row] = await query(
    `SELECT count(*)::int AS count,
            ceil(extract(epoch FROM min(created_at) + interval '1 hour' - now())) AS seconds
     FROM chat_requests
     WHERE ip = $1 AND created_at > now() - interval '1 hour'`,
    [ip],
  );
  if (Number(row?.count ?? 0) < CHAT_REQUESTS_PER_HOUR)
    return { allowed: true };
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Number(row?.seconds ?? 3600)),
  };
}

/** How many chat requests `ip` has left this hour, without counting one. */
export async function chatRequestsLeft(ip: string): Promise<number> {
  const [row] = await query(
    `SELECT count(*)::int AS count FROM chat_requests
     WHERE ip = $1 AND created_at > now() - interval '1 hour'`,
    [ip],
  );
  return Math.max(0, CHAT_REQUESTS_PER_HOUR - Number(row?.count ?? 0));
}

/** About one request in this many also deletes every expired row, for all IPs. */
const PURGE_EVERY = 50;

/**
 * Counts one chat request for `ip`, unless it already made CHAT_REQUESTS_PER_HOUR in
 * the last hour: then nothing is counted, and `retryAfterSeconds` says when its oldest
 * request in the window leaves it. One statement checks and inserts, as `saveNote` does.
 * Requests at the same instant can overshoot the limit by a few; that is acceptable for a
 * cost cap. Now and then (`purge`, about 1 in PURGE_EVERY), rows past the window are
 * deleted for every IP, so IPs that never come back don't leave rows behind.
 */
export async function takeChatRequest(
  ip: string,
  options: { purge?: boolean } = {},
): Promise<ChatQuota> {
  if (options.purge ?? Math.random() < 1 / PURGE_EVERY) {
    await query(
      `DELETE FROM chat_requests WHERE created_at <= now() - interval '1 hour'`,
      [],
    );
  }
  const inserted = await query(
    `INSERT INTO chat_requests (ip)
     SELECT $1
     WHERE (
       SELECT count(*) FROM chat_requests
       WHERE ip = $1 AND created_at > now() - interval '1 hour'
     ) < $2
     RETURNING ip`,
    [ip, CHAT_REQUESTS_PER_HOUR],
  );
  if (inserted.length > 0) return { allowed: true };

  const [oldest] = await query(
    `SELECT ceil(extract(epoch FROM min(created_at) + interval '1 hour' - now())) AS seconds
     FROM chat_requests
     WHERE ip = $1 AND created_at > now() - interval '1 hour'`,
    [ip],
  );
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Number(oldest?.seconds ?? 3600)),
  };
}
