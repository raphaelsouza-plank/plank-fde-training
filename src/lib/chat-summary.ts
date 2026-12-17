import "server-only";

import { createHash } from "node:crypto";

import type { Summary } from "@/lib/context";

/**
 * Each web chat's latest summary, kept in memory so the next message past the budget
 * folds in only what newly dropped out (`compact` in `context.ts`). A chat is one
 * visitor's: the key is the visitor and the chat's id, hashed as it comes from the
 * browser, so another visitor's chat with the same id never reads it. Each instance keeps
 * its own: a chat served by another, or after a restart, summarizes from scratch once.
 */

/** Chats kept at most: past it, the least recently used goes, so memory stays bounded. */
export const MAX_CHAT_SUMMARIES = 10_000;

/** Summaries by key, in order of last use, oldest first. */
const summaries = new Map<string, Summary>();

const keyOf = (visitor: string, chatId: string) =>
  `${visitor}:${createHash("sha256").update(chatId).digest("hex")}`;

/** The visitor's summary of this chat, if this instance kept one. */
export function chatSummary(
  visitor: string,
  chatId: string,
): Summary | undefined {
  const key = keyOf(visitor, chatId);
  const summary = summaries.get(key);
  if (summary) {
    // Moved to the end: the map stays in order of last use.
    summaries.delete(key);
    summaries.set(key, summary);
  }
  return summary;
}

/** Keeps `summary` as the visitor's summary of this chat. */
export function keepChatSummary(
  visitor: string,
  chatId: string,
  summary: Summary,
) {
  const key = keyOf(visitor, chatId);
  summaries.delete(key);
  summaries.set(key, summary);
  if (summaries.size > MAX_CHAT_SUMMARIES) {
    summaries.delete(summaries.keys().next().value!);
  }
}

/** Forgets every summary: for tests, which share one process. */
export function resetChatSummaries() {
  summaries.clear();
}
