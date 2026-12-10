import type { UIMessage } from "ai";

/**
 * The web chat's conversations, kept in this browser's localStorage. Components read
 * them with `useSyncExternalStore(subscribe, getConversations, getServerConversations)`
 * and write them with `saveConversations`.
 */

export type Conversation = {
  id: string;
  /** From the first question, cut short. */
  title: string;
  messages: UIMessage[];
  /** When it last changed, in milliseconds since the epoch. */
  updatedAt: number;
};

export const CONVERSATIONS_STORAGE = "workbot-conversations";

/** Characters a title keeps from the first question. */
export const TITLE_LENGTH = 60;

/** The list when nothing is stored, and on the server: one constant, so it never changes. */
const EMPTY: readonly Conversation[] = Object.freeze([]);

// The parsed list, cached by the raw string it came from: while the stored string is the
// same, getConversations returns the same array, so useSyncExternalStore doesn't render.
let cachedRaw: string | null = null;
let cached: readonly Conversation[] = EMPTY;

const listeners = new Set<() => void>();

function isConversation(value: unknown): value is Conversation {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === "string" &&
    typeof entry.title === "string" &&
    typeof entry.updatedAt === "number" &&
    Array.isArray(entry.messages)
  );
}

/** The stored list; anything unreadable counts as empty, and bad entries are skipped. */
function parse(raw: string | null): readonly Conversation[] {
  if (!raw) return EMPTY;
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter(isConversation) : EMPTY;
  } catch {
    return EMPTY;
  }
}

function readRaw(): string | null {
  try {
    return localStorage.getItem(CONVERSATIONS_STORAGE);
  } catch {
    return null;
  }
}

/** The stored conversations, most recent first; the same array while nothing changed. */
export function getConversations(): readonly Conversation[] {
  const raw = readRaw();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cached = parse(raw);
  }
  return cached;
}

/**
 * The list on the server and during hydration: always empty, so the server's HTML and
 * the browser's first render agree; the stored list arrives right after.
 */
export function getServerConversations(): readonly Conversation[] {
  return EMPTY;
}

/** Calls `listener` when the list changes, in this tab or another one. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === CONVERSATIONS_STORAGE || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Stores the list and tells the subscribers. A full or blocked storage keeps the old list. */
export function saveConversations(
  conversations: readonly Conversation[],
): void {
  try {
    localStorage.setItem(CONVERSATIONS_STORAGE, JSON.stringify(conversations));
  } catch {
    return;
  }
  for (const listener of listeners) listener();
}

/** A title from the first question: its text on one line, cut to TITLE_LENGTH. */
export function titleFrom(messages: readonly UIMessage[]): string {
  const question = messages.find((message) => message.role === "user");
  const text = (question?.parts ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "New chat";
  return text.length > TITLE_LENGTH
    ? `${text.slice(0, TITLE_LENGTH - 1).trimEnd()}…`
    : text;
}

/**
 * The list with this conversation's messages saved and the conversation moved to the
 * front. A conversation keeps the title it got from its first question.
 */
export function upsertConversation(
  conversations: readonly Conversation[],
  update: { id: string; messages: UIMessage[] },
  now: number = Date.now(),
): Conversation[] {
  const existing = conversations.find(
    (conversation) => conversation.id === update.id,
  );
  return [
    {
      id: update.id,
      title: existing?.title ?? titleFrom(update.messages),
      messages: update.messages,
      updatedAt: now,
    },
    ...conversations.filter((conversation) => conversation.id !== update.id),
  ];
}
