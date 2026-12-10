import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

import { config } from "@/lib/config";
import { query } from "@/lib/db";

/**
 * Who may use the web chat, until it has signed-in users: callers who send the shared
 * secret (CHAT_API_SECRET), each client IP at most CHAT_REQUESTS_PER_HOUR times an hour.
 */

/** Chat requests one client IP can make in any hour. */
export const CHAT_REQUESTS_PER_HOUR = 10;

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
 * The client's IP: the first `x-forwarded-for` entry (Vercel sets the header), then
 * `x-real-ip`, else "unknown", which then shares one limit.
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}

export type ChatQuota =
  { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Counts one chat request for `ip`, unless it already made CHAT_REQUESTS_PER_HOUR in
 * the last hour: then nothing is counted, and `retryAfterSeconds` says when its oldest
 * request in the window leaves it. One statement checks and inserts, as `saveNote` does.
 * Requests at the same instant can overshoot the limit by a few; that is acceptable for a
 * cost cap.
 */
export async function takeChatRequest(ip: string): Promise<ChatQuota> {
  // Rows that left the window are no longer needed.
  await query(
    `DELETE FROM chat_requests WHERE ip = $1 AND created_at <= now() - interval '1 hour'`,
    [ip],
  );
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
