import { z } from "zod";

import { query } from "./db.ts";
import { isCurrent, open, seal } from "./secrets.ts";

/**
 * A person's own token for a service, kept sealed (src/lib/secrets.ts) in the
 * `credentials` table: one live token per person and service, a new one replacing the
 * last. Nothing here returns a token but `openCredential`, for the one call that needs
 * it; a person or an admin sees only that one is connected, and since when. Plain Node
 * loads it (`pnpm users`).
 */

/** The services a token can be for; the table's CHECK holds the same list. */
export type Service = "github";

/**
 * A token as pasted, trimmed: 20 to 255 printable ASCII characters, as every GitHub
 * token is. A control or non-ASCII character is refused: in an HTTP header it would
 * throw an error that quotes the token, past where redaction can tell it ends.
 */
export const TokenSchema = z
  .string()
  .trim()
  .regex(
    /^[\x21-\x7e]{20,255}$/,
    "A token is one word of 20 to 255 characters.",
  );

/** What anyone may see of a connected token: that it is there, and since when. */
export type Connected = { id: string; user_id: string; created_at: Date };

/** Seals `token` for `userId`, replacing (revoking) the one they had. */
export async function saveCredential(
  userId: string,
  service: Service,
  token: string,
): Promise<Connected> {
  const { fingerprint, sealed } = seal(TokenSchema.parse(token), userId);
  // One statement, so a failed save never leaves the person without their old token:
  // the live row (one per person and service, a unique index) takes the new one.
  const [row] = await query<Connected>(
    `INSERT INTO credentials (id, user_id, service, fingerprint, sealed)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, service) WHERE revoked_at IS NULL DO UPDATE
       SET id = excluded.id, fingerprint = excluded.fingerprint,
           sealed = excluded.sealed, created_at = now()
     RETURNING id, user_id, created_at`,
    [crypto.randomUUID(), userId, service, fingerprint, sealed],
  );
  return row!;
}

/** The live token `userId` connected for `service`, or null: never the token itself. */
export async function connected(
  userId: string,
  service: Service,
): Promise<Connected | null> {
  const [row] = await query<Connected>(
    `SELECT id, user_id, created_at FROM credentials
     WHERE user_id = $1 AND service = $2 AND revoked_at IS NULL`,
    [userId, service],
  );
  return row ?? null;
}

/** Every live token for `service` by its user, for an admin's list: since when. */
export async function connectedByUser(
  service: Service,
): Promise<Map<string, Connected>> {
  const rows = await query<Connected>(
    `SELECT id, user_id, created_at FROM credentials
     WHERE service = $1 AND revoked_at IS NULL`,
    [service],
  );
  return new Map(rows.map((row) => [row.user_id, row]));
}

/**
 * The live token `userId` connected for `service`, opened for the one call that needs
 * it, or null when they connected none. One that can't be opened throws.
 */
export async function openCredential(
  userId: string,
  service: Service,
): Promise<string | null> {
  const [row] = await query<{ fingerprint: string; sealed: string }>(
    `SELECT fingerprint, sealed FROM credentials
     WHERE user_id = $1 AND service = $2 AND revoked_at IS NULL`,
    [userId, service],
  );
  return row ? open(row, userId) : null;
}

/** Revokes `userId`'s live token for `service`; false when there was none. */
export async function revokeCredential(
  userId: string,
  service: Service,
): Promise<boolean> {
  const rows = await query(
    `UPDATE credentials SET revoked_at = now()
     WHERE user_id = $1 AND service = $2 AND revoked_at IS NULL RETURNING id`,
    [userId, service],
  );
  return rows.length > 0;
}

/**
 * Reseals every live token not yet under SECRETS_KEY (opened with SECRETS_KEY_PREVIOUS),
 * so the old key can go; returns how many moved. One that can't be opened throws,
 * before anything after it is changed.
 */
export async function resealAll(): Promise<number> {
  const rows = await query<{
    id: string;
    user_id: string;
    fingerprint: string;
    sealed: string;
  }>(
    `SELECT id, user_id, fingerprint, sealed FROM credentials WHERE revoked_at IS NULL`,
  );
  let moved = 0;
  for (const row of rows) {
    if (isCurrent(row)) continue;
    const next = seal(open(row, row.user_id), row.user_id);
    await query(
      `UPDATE credentials SET fingerprint = $2, sealed = $3 WHERE id = $1`,
      [row.id, next.fingerprint, next.sealed],
    );
    moved += 1;
  }
  return moved;
}
