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

/** Conversations kept: saving one more drops the oldest. */
export const MAX_CONVERSATIONS = 50;

/**
 * Characters of a tool's output that are kept: the reply already says what mattered, and
 * a tool's raw output (a whole web page, say) shouldn't stay on the device.
 */
export const TOOL_OUTPUT_LENGTH = 500;

/** A conversation's title until it has a question with text. */
export const UNTITLED = "New chat";

/** The list when nothing is stored, and on the server: one constant, so it never changes. */
const EMPTY: readonly Conversation[] = Object.freeze([]);

// The parsed list, cached by the raw string it came from: while the stored string is the
// same, getConversations returns the same array, so useSyncExternalStore doesn't render.
let cachedRaw: string | null = null;
let cached: readonly Conversation[] = EMPTY;

const listeners = new Set<() => void>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The shape useChat and Message rely on: an id, a role, and parts that each have a type. */
export function isMessage(value: unknown): value is UIMessage {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.role === "user" ||
      value.role === "assistant" ||
      value.role === "system") &&
    Array.isArray(value.parts) &&
    value.parts.every((part) => isRecord(part) && typeof part.type === "string")
  );
}

/**
 * A stored conversation the chat can open. Anything else, such as an entry from an older
 * version or one edited by hand, is skipped rather than crashing the chat or being sent
 * back to the model as history.
 */
function isConversation(value: unknown): value is Conversation {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.updatedAt === "number" &&
    Array.isArray(value.messages) &&
    value.messages.every(isMessage)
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

/**
 * Stores the list and tells the subscribers. Returns false when the storage is full or
 * blocked: the old list stays, and the caller can say the conversation wasn't kept.
 */
export function saveConversations(
  conversations: readonly Conversation[],
): boolean {
  try {
    localStorage.setItem(CONVERSATIONS_STORAGE, JSON.stringify(conversations));
  } catch {
    return false;
  }
  for (const listener of listeners) listener();
  return true;
}

/** A title from the first question: its text on one line, cut to TITLE_LENGTH. */
export function titleFrom(messages: readonly UIMessage[]): string {
  const question = messages.find((message) => message.role === "user");
  const text = (question?.parts ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return UNTITLED;
  return text.length > TITLE_LENGTH
    ? `${text.slice(0, TITLE_LENGTH - 1).trimEnd()}…`
    : text;
}

/** A tool output cut to TOOL_OUTPUT_LENGTH characters, as text. */
function shortOutput(output: unknown): string {
  const text =
    typeof output === "string" ? output : (JSON.stringify(output) ?? "");
  return text.length > TOOL_OUTPUT_LENGTH
    ? `${text.slice(0, TOOL_OUTPUT_LENGTH - 1)}…`
    : text;
}

/** The messages as they are stored: each tool's output cut short. */
function forStorage(messages: UIMessage[]): UIMessage[] {
  return messages.map((message) => ({
    ...message,
    parts: message.parts.map((part) =>
      (part.type.startsWith("tool-") || part.type === "dynamic-tool") &&
      "output" in part &&
      part.output !== undefined
        ? { ...part, output: shortOutput(part.output) }
        : part,
    ) as UIMessage["parts"],
  }));
}

/**
 * The list with this conversation's messages saved (tool outputs cut short) and the
 * conversation moved to the front, keeping the MAX_CONVERSATIONS newest. A conversation
 * keeps the title it got from its first question, once it has one.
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
      title:
        existing && existing.title !== UNTITLED
          ? existing.title
          : titleFrom(update.messages),
      messages: forStorage(update.messages),
      updatedAt: now,
    },
    ...conversations.filter((conversation) => conversation.id !== update.id),
  ].slice(0, MAX_CONVERSATIONS);
}
