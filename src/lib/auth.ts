import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import { NO_STORE } from "./api-lock.ts";
import { query } from "./db.ts";
import {
  reaches,
  ROLES,
  type Role,
  SESSION_COOKIE,
  SESSION_SECONDS,
} from "./sign-in.ts";

/**
 * Who is asking, and what they may do. A person or a service signs in with a key: a
 * bearer key on an API call, or a key traded at /sign-in for a session cookie that
 * lasts 7 days. Keys and session tokens are random and kept only as their sha256 hash,
 * so the database never holds one that works; a session belongs to its key, so revoking
 * the key ends it. Routes check with `authorized` here, pages and Server Actions with
 * `requireUser` (src/lib/require-user.ts); what a page renders by role is a
 * convenience, never the boundary. Plain Node loads this module (`pnpm users`).
 */

export const UserSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(["person", "service"]),
  role: z.enum(ROLES),
});
export type User = z.infer<typeof UserSchema>;

export const NewUserSchema = UserSchema.omit({ id: true });
export type NewUser = z.infer<typeof NewUserSchema>;

// A key and a session token: a prefix that says which, then 32 random bytes.
const KEY = /^wbk_[A-Za-z0-9_-]{43}$/;
const TOKEN = /^wbs_[A-Za-z0-9_-]{43}$/;

const token = (prefix: "wbk" | "wbs") =>
  `${prefix}_${randomBytes(32).toString("base64url")}`;

const hashOf = (secret: string) =>
  createHash("sha256").update(secret).digest("hex");

/** Whether `user` holds `role` or one above it. No user permits nothing. */
export function permits(user: User | null, role: Role): boolean {
  return reaches(user?.role ?? null, role);
}

/** The user with `id`, or null. */
export async function getUser(id: string): Promise<User | null> {
  const [row] = await query(
    `SELECT id, name, kind, role FROM users WHERE id = $1`,
    [z.uuid().parse(id)],
  );
  return row ? UserSchema.parse(row) : null;
}

/** Adds a person or a service; the input is checked first, and a bad one throws. */
export async function createUser(input: NewUser): Promise<User> {
  const user = { id: crypto.randomUUID(), ...NewUserSchema.parse(input) };
  await query(
    `INSERT INTO users (id, name, kind, role) VALUES ($1, $2, $3, $4)`,
    [user.id, user.name, user.kind, user.role],
  );
  return user;
}

/**
 * A new key for a user, beside any it already holds. The key itself is returned once
 * and never stored; a user that doesn't exist throws.
 */
export async function issueKey(
  userId: string,
): Promise<{ id: string; key: string }> {
  const id = crypto.randomUUID();
  const key = token("wbk");
  await query(`INSERT INTO keys (id, user_id, hash) VALUES ($1, $2, $3)`, [
    id,
    z.uuid().parse(userId),
    hashOf(key),
  ]);
  return { id, key };
}

/** Revokes a key, which ends every session it started; false when no live key has the id. */
export async function revokeKey(id: string): Promise<boolean> {
  const rows = await query(
    `UPDATE keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
    [z.uuid().parse(id)],
  );
  return rows.length > 0;
}

/**
 * Trades a live key for a session token that lasts 7 days, or null for any other key.
 * Each sign-in first deletes every expired session, so the table doesn't grow forever.
 */
export async function startSession(
  key: string,
): Promise<{ token: string; expiresAt: Date } | null> {
  if (!KEY.test(key)) return null;
  await query(`DELETE FROM sessions WHERE expires_at <= now()`, []);
  const session = token("wbs");
  const [row] = await query<{ expires_at: Date }>(
    `INSERT INTO sessions (id, key_id, hash, expires_at)
     SELECT $1, id, $2, now() + make_interval(secs => $4)
     FROM keys WHERE hash = $3 AND revoked_at IS NULL
     RETURNING expires_at`,
    [crypto.randomUUID(), hashOf(session), hashOf(key), SESSION_SECONDS],
  );
  return row ? { token: session, expiresAt: row.expires_at } : null;
}

/** Ends a session; a token that names none changes nothing. */
export async function endSession(session: string): Promise<void> {
  if (TOKEN.test(session)) {
    await query(`DELETE FROM sessions WHERE hash = $1`, [hashOf(session)]);
  }
}

/**
 * The user behind a request: its bearer key, else its session cookie. A malformed,
 * unknown or revoked key, and an expired session, are no user.
 */
export async function userOf(request: Headers): Promise<User | null> {
  const bearer = bearerOf(request);
  if (bearer !== undefined) {
    if (!KEY.test(bearer)) return null;
    return one(
      `SELECT u.id, u.name, u.kind, u.role FROM keys k JOIN users u ON u.id = k.user_id
       WHERE k.hash = $1 AND k.revoked_at IS NULL`,
      hashOf(bearer),
    );
  }
  const session = sessionCookie(request.get("cookie"));
  if (!session || !TOKEN.test(session)) return null;
  return one(
    `SELECT u.id, u.name, u.kind, u.role FROM sessions s
     JOIN keys k ON k.id = s.key_id JOIN users u ON u.id = k.user_id
     WHERE s.hash = $1 AND s.expires_at > now() AND k.revoked_at IS NULL`,
    hashOf(session),
  );
}

/** The `Authorization: Bearer <token>` a request sends, if any. */
function bearerOf(request: Headers): string | undefined {
  return /^Bearer (\S+)$/.exec(request.get("authorization") ?? "")?.[1];
}

/**
 * Whether a request sends a bearer that claims to be a WorkBot key (`wbk_…`), well
 * formed or not: where `userOf` finds no user, such a key is wrong, not missing.
 */
export function claimsKey(request: Headers): boolean {
  return bearerOf(request)?.startsWith("wbk_") ?? false;
}

async function one(text: string, hash: string): Promise<User | null> {
  const [row] = await query(text, [hash]);
  return row ? UserSchema.parse(row) : null;
}

function sessionCookie(cookie: string | null): string | undefined {
  for (const part of (cookie ?? "").split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === SESSION_COOKIE) return value.join("=");
  }
  return undefined;
}

/** For a route: the user, or the 401 (no or a bad key) or 403 (below `role`) to answer. */
export async function authorized(
  request: Request,
  role: Role,
): Promise<User | Response> {
  const user = await userOf(request.headers);
  if (!user) {
    return Response.json(
      { error: "Sign in: send a key as Authorization: Bearer <key>." },
      { status: 401, headers: { ...NO_STORE, "WWW-Authenticate": "Bearer" } },
    );
  }
  if (!permits(user, role)) {
    return Response.json(
      { error: `This needs the ${role} role or above.` },
      { status: 403, headers: NO_STORE },
    );
  }
  return user;
}

type KeyDates<T> = { id: string; created_at: T; revoked_at: T | null };

/** Every user with their keys (ids and when made or revoked, never a key), for admins. */
export async function listUsers(): Promise<
  (User & { keys: KeyDates<Date>[] })[]
> {
  // json_agg sends the dates as text: they are read back as Dates below.
  const rows = await query<User & { keys: KeyDates<string>[] }>(
    `SELECT u.id, u.name, u.kind, u.role,
            coalesce(json_agg(json_build_object('id', k.id, 'created_at', k.created_at,
              'revoked_at', k.revoked_at) ORDER BY k.created_at)
              FILTER (WHERE k.id IS NOT NULL), '[]') AS keys
     FROM users u LEFT JOIN keys k ON k.user_id = u.id
     GROUP BY u.id ORDER BY u.created_at, u.name`,
  );
  return rows.map(({ keys, ...user }) => ({
    ...UserSchema.parse(user),
    keys: keys.map((key) => ({
      id: key.id,
      created_at: new Date(key.created_at),
      revoked_at: key.revoked_at ? new Date(key.revoked_at) : null,
    })),
  }));
}
