import { APP_ROLE, query } from "../db.ts";

/**
 * Runs `work` as the embedded database's owner, then steps down to the app's role
 * again: for tests that change the schema (drop or rename a table) to make a query
 * fail. The app itself never does this; its connection stays workbot_app.
 */
export async function asOwner<T>(work: () => Promise<T>): Promise<T> {
  await query("RESET ROLE");
  try {
    return await work();
  } finally {
    await query(`SET ROLE ${APP_ROLE}`);
  }
}
