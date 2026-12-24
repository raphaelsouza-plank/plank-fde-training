"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";

import { checkChatAccess, clientIp, takeChatRequest } from "@/lib/chat-access";
import { syncTickets } from "@/lib/github";

/** What Sync now shows: an error, whether the key is needed, and how many came. */
export type SyncState = {
  error: string | null;
  needsKey?: boolean;
  pulled?: number;
};

/**
 * Server Action behind Sync now: with the chat's access key (sent by the page; a wrong
 * one costs a turn), pulls what changed in GitHub into the copy, then refreshes the
 * page. A failed pull leaves the copy as it was.
 */
export async function syncNow(key: string): Promise<SyncState> {
  const access = checkChatAccess(key ? `Bearer ${key}` : null);
  if (access === "unconfigured") {
    console.error(
      "syncNow: CHAT_API_SECRET is not set; refusing outside development.",
    );
    return { error: "Syncing the tickets isn't available here." };
  }
  if (access === "unauthorized") {
    try {
      await takeChatRequest(clientIp(await headers()));
    } catch (error) {
      console.error(`syncNow: the request limit can't be checked: ${error}`);
    }
    return {
      error: "Enter the chat's access key below, then sync again.",
      needsKey: true,
    };
  }
  let result: Awaited<ReturnType<typeof syncTickets>>;
  try {
    result = await syncTickets();
  } catch (error) {
    console.error(`syncNow: ${error instanceof Error ? error.message : error}`);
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
  return { error: null, pulled: result.pulled };
}
