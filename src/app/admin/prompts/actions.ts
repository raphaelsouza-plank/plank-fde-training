"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";

import { checkChatAccess, clientIp, takeChatRequest } from "@/lib/chat-access";
import {
  addVersion,
  PromptError,
  setShares,
  SYSTEM_PROMPT_NAME,
} from "@/lib/prompts";
import { withTrace } from "@/lib/tracing";

import { SHARE_FIELD } from "./fields";

/** What a form on /admin/prompts shows after a submit: an error, and whether the key is needed. */
export type PromptFormState = {
  error: string | null;
  needsKey?: boolean;
  /** What was saved, for the form to confirm. */
  saved?: string;
};

/** Admin actions are traced as admin; none of them calls a model. */
const TRACE = { tenant: "admin", name: "prompts", prompt: "none" };

/**
 * Server Action behind "Add a version": with the chat's access key (sent by the page
 * under `key`; a wrong one costs a turn), adds the form's `text` and `note` as the
 * next version of WorkBot's system prompt, with no traffic. Empty text is refused.
 */
export async function addPromptVersion(
  _state: PromptFormState,
  formData: FormData,
): Promise<PromptFormState> {
  return withTrace(TRACE, () =>
    guarded(formData, "adding a version", async () => {
      const version = await addVersion(
        SYSTEM_PROMPT_NAME,
        String(formData.get("text") ?? ""),
        String(formData.get("note") ?? ""),
      );
      return `Added version ${version}, with no traffic yet.`;
    }),
  );
}

/**
 * Server Action behind "Save the split": with the chat's access key, saves the shares
 * in the `share-<version>` fields, each a whole percent, together adding up to 100. A
 * split that breaks a rule is refused and the old one stays. New chats follow it; a
 * chat already under way keeps its version.
 */
export async function saveSplit(
  _state: PromptFormState,
  formData: FormData,
): Promise<PromptFormState> {
  return withTrace(TRACE, () =>
    guarded(formData, "saving the split", async () => {
      const shares: Record<number, number> = {};
      for (const [field, value] of formData) {
        if (!field.startsWith(SHARE_FIELD)) continue;
        const version = field.slice(SHARE_FIELD.length);
        // A version named twice, or not as a plain number: a forged form, refused.
        if (!/^\d+$/.test(version) || Number(version) in shares) {
          throw new PromptError("Each version's share can be given once.");
        }
        const text = String(value).trim();
        // "" or "4.5" is not a whole percent: refused, never read as 0 or rounded.
        if (!/^\d{1,3}$/.test(text)) {
          throw new PromptError("Each share is a whole percent from 0 to 100.");
        }
        shares[Number(version)] = Number(text);
      }
      await setShares(SYSTEM_PROMPT_NAME, shares);
      return "Saved the split. New chats follow it.";
    }),
  );
}

/**
 * Runs `change` only with the chat's access key, then refreshes the page. A PromptError becomes the form's message; any other failure is
 * logged and shown as a plain one.
 */
async function guarded(
  formData: FormData,
  what: string,
  change: () => Promise<string>,
): Promise<PromptFormState> {
  const key = formData.get("key");
  const access = checkChatAccess(
    typeof key === "string" && key ? `Bearer ${key}` : null,
  );
  if (access === "unconfigured") {
    console.error(
      `/admin/prompts: CHAT_API_SECRET is not set; refusing ${what} outside development.`,
    );
    return { error: "Changing prompts isn't available here." };
  }
  if (access === "unauthorized") {
    try {
      // A wrong key counts as a turn, and once the hour's turns are spent no more
      // guesses are taken, so keys can't be guessed without limit.
      const quota = await takeChatRequest(clientIp(await headers()));
      if (!quota.allowed) {
        return { error: "Too many tries this hour; try again later." };
      }
    } catch (error) {
      console.error(
        `/admin/prompts: the request limit can't be checked: ${error}`,
      );
    }
    return {
      error: `Enter the chat's access key below, then try ${what} again.`,
      needsKey: true,
    };
  }
  try {
    const saved = await change();
    refresh();
    return { error: null, saved };
  } catch (error) {
    if (error instanceof PromptError) return { error: error.message };
    console.error(`/admin/prompts: ${what} failed: ${error}`);
    return { error: `Something went wrong ${what}. Try again.` };
  }
}
