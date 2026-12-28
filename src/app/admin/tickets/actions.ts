"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";

import { checkChatAccess, clientIp, takeChatRequest } from "@/lib/chat-access";
import { reconcileTickets, syncTickets } from "@/lib/github";

/**
 * What Sync now and Reconcile now show: an error, whether the key is needed, how many
 * issues came and, after a reconciliation, how many the copy had missed and how many
 * were gone.
 */
export type SyncState = {
  error: string | null;
  needsKey?: boolean;
  pulled?: number;
  missed?: number;
  gone?: number;
};

/**
 * Server Action behind Sync now: with the chat's access key (sent by the page; a wrong
 * one costs a turn), pulls what changed in GitHub into the copy, then refreshes the
 * page. A failed pull leaves the copy as it was.
 */
export async function syncNow(key: string): Promise<SyncState> {
  return withKey("syncNow", key, async () => {
    const result = await syncTickets();
    return "skipped" in result ? result : { pulled: result.pulled };
  });
}

/**
 * Server Action behind Reconcile now: with the same key, pulls every issue, open and
 * closed, drops the rows GitHub no longer has, and says how many were missed and gone.
 */
export async function reconcileNow(key: string): Promise<SyncState> {
  return withKey("reconcileNow", key, reconcileTickets);
}

/** Runs `pull` once the key checks out, and answers with its counts or a plain error. */
async function withKey(
  name: string,
  key: string,
  pull: () => Promise<
    { pulled: number; missed?: number; gone?: number } | { skipped: true }
  >,
): Promise<SyncState> {
  const access = checkChatAccess(key ? `Bearer ${key}` : null);
  if (access === "unconfigured") {
    console.error(
      `${name}: CHAT_API_SECRET is not set; refusing outside development.`,
    );
    return { error: "Syncing the tickets isn't available here." };
  }
  if (access === "unauthorized") {
    try {
      await takeChatRequest(clientIp(await headers()));
    } catch (error) {
      console.error(`${name}: the request limit can't be checked: ${error}`);
    }
    return {
      error: "Enter the chat's access key below, then sync again.",
      needsKey: true,
    };
  }
  let result: Awaited<ReturnType<typeof pull>>;
  try {
    result = await pull();
  } catch (error) {
    console.error(`${name}: ${error instanceof Error ? error.message : error}`);
    return {
      error:
        "The pull failed: GitHub couldn't be reached or refused the token. The copy is unchanged.",
    };
  }
  if ("skipped" in result) {
    return {
      error: "No ticketing system is set up: set GITHUB_TOKEN and GITHUB_REPO.",
    };
  }
  refresh();
  return { error: null, ...result };
}
