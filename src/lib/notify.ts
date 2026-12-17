import "server-only";

import { z } from "zod";

import { query } from "@/lib/db";

/**
 * The outbox: the messages WorkBot would send by mail or chat, in the `notifications`
 * table (see `src/lib/schema.ts`). Nothing sends them yet; an integration would read
 * them from here.
 */

export const NotificationSchema = z.object({
  id: z.uuid(),
  recipient: z.string(),
  message: z.string(),
  link: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type Notification = z.infer<typeof NotificationSchema>;

const COLUMNS = `id, recipient, message, link, created_at AS "createdAt"`;

/** Queues a message for `recipient`, with a link to what it is about. */
export async function notify(
  recipient: string,
  message: string,
  link: string | null = null,
): Promise<Notification> {
  const rows = await query(
    `INSERT INTO notifications (id, recipient, message, link)
     VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
    [crypto.randomUUID(), recipient, message, link],
  );
  return NotificationSchema.parse(rows[0]);
}

/** Whether a message about `link` was queued in the last `hours`: not to repeat it. */
export async function notifiedSince(
  link: string,
  hours: number,
): Promise<boolean> {
  const rows = await query(
    `SELECT 1 FROM notifications
     WHERE link = $1 AND created_at > now() - make_interval(secs => $2::double precision * 3600)
     LIMIT 1`,
    [link, hours],
  );
  return rows.length > 0;
}

/** The queued messages, oldest first, or only `recipient`'s. */
export async function listNotifications(
  recipient?: string,
): Promise<Notification[]> {
  const rows = recipient
    ? await query(
        `SELECT ${COLUMNS} FROM notifications WHERE recipient = $1
         ORDER BY created_at, seq`,
        [recipient],
      )
    : await query(
        `SELECT ${COLUMNS} FROM notifications ORDER BY created_at, seq`,
      );
  return rows.map((row) => NotificationSchema.parse(row));
}
