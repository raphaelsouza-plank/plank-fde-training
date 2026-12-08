import "server-only";

import { query } from "@/lib/db";

/** How long the database may take to answer before it counts as unreachable. */
export const DATABASE_TIMEOUT_MS = 3000;

/**
 * Whether the database answers `SELECT 1` within `timeoutMs`. Never throws: any error,
 * or no answer in time, is false (and is logged on the server, never sent to callers).
 */
export async function isDatabaseReachable(
  timeoutMs = DATABASE_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`No answer within ${timeoutMs}ms`)),
      timeoutMs,
    );
  });

  try {
    await Promise.race([query("SELECT 1"), timeout]);
    return true;
  } catch (error) {
    console.error("Health check: the database is unreachable.", error);
    return false;
  } finally {
    clearTimeout(timer);
  }
}
