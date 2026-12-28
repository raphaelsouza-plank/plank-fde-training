"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, isTextUIPart, type UIMessage } from "ai";
import { ArrowUp, Square } from "lucide-react";
import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";

import { Message } from "@/components/message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { accessKeyHeaders, saveAccessKey } from "@/lib/access-key";
import { MODEL_UNAVAILABLE } from "@/lib/chat-errors";
import { cn } from "@/lib/utils";

export { ACCESS_KEY_STORAGE } from "@/lib/access-key";

/** How close to the bottom, in pixels, still counts as "at the bottom". */
const BOTTOM_SLACK = 32;

/** The tallest the message box grows, in pixels, before it scrolls. */
const MAX_INPUT_HEIGHT = 200;

/**
 * True when the last message is a reply with something in it: a Stop pressed before any
 * text or tool arrived leaves nothing worth keeping.
 */
function hasReply(messages: UIMessage[]): boolean {
  const last = messages.at(-1);
  return (
    last?.role === "assistant" &&
    last.parts.some((part) =>
      part.type === "text"
        ? part.text.trim() !== ""
        : part.type !== "step-start",
    )
  );
}

/** A 429's message, as the server wrote it, or a plain one when it has none. */
async function limitMessage(response: Response): Promise<string> {
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  return body &&
    typeof body === "object" &&
    "error" in body &&
    typeof body.error === "string" &&
    body.error
    ? body.error
    : "You reached the chat's limit. Try again later.";
}

/**
 * The web chat with WorkBot, over `useChat` and `/api/chat`. The message list follows
 * the reply while the reader is at the bottom and stops when they scroll up. A pulsing
 * dot shows while the request waits, and a Stop button while the reply streams. Enter
 * sends; Shift+Enter adds a line. The chat's access key, asked for when the server
 * answers 401, is kept in sessionStorage and sent as `Authorization: Bearer <key>`.
 *
 * One Chat holds one conversation: `id` and `initialMessages` set it, and the parent
 * keys Chat by `id`, so switching conversations mounts a fresh one. `onMessages` gets the
 * messages each time a reply ends (the status returns to ready), once per reply, not per
 * token.
 */
export const Chat = memo(function Chat({
  assistant,
  id,
  initialMessages,
  onMessages,
  className,
}: {
  /** The assistant's name, from the served customer's file. */
  assistant: string;
  id?: string;
  initialMessages?: UIMessage[];
  onMessages?: (messages: UIMessage[]) => void;
  /** Classes for the chat's box, such as a fixed height in place of the page's. */
  className?: string;
}) {
  const [needsKey, setNeedsKey] = useState(false);
  // A 429's message from the server: which limit was reached, and when to try again.
  const [limited, setLimited] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const keyId = useId();

  const [transport] = useState(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        headers: accessKeyHeaders,
        // Reads the status before useChat sees the response: a 401 asks for the key, a
        // 429 shows the server's message, the hourly or the 5-minute limit.
        fetch: async (url, init) => {
          const response = await fetch(url, init);
          if (response.status === 401) setNeedsKey(true);
          setLimited(
            response.status === 429 ? await limitMessage(response) : null,
          );
          return response;
        },
      }),
  );
  // The latest onMessages, read when a reply finishes.
  const reportMessages = useRef(onMessages);
  useEffect(() => {
    reportMessages.current = onMessages;
  }, [onMessages]);

  const {
    messages,
    setMessages,
    sendMessage,
    regenerate,
    status,
    stop,
    error,
  } = useChat({
    id,
    messages: initialMessages,
    transport,
    // useChat calls this right after the status returns to ready: once per reply, not
    // per token, however quickly the reply arrived. A failed request isn't reported.
    onFinish: ({ messages, isError }) => {
      if (!isError && hasReply(messages)) reportMessages.current?.(messages);
    },
  });

  // The route's own sentence when no model answered; any other failure's text, which
  // may come from anywhere, stays out of the page.
  const failure =
    limited ??
    (error?.message === MODEL_UNAVAILABLE
      ? MODEL_UNAVAILABLE
      : "Something went wrong. Try again.");

  const list = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const textarea = useRef<HTMLTextAreaElement>(null);

  // Follow the reply while the reader is at the bottom of the list.
  useLayoutEffect(() => {
    const element = list.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [messages, status]);

  function onScroll() {
    const element = list.current;
    if (!element) return;
    following.current =
      element.scrollHeight - element.scrollTop - element.clientHeight <=
      BOTTOM_SLACK;
  }

  /** Fits the message box to its content, up to MAX_INPUT_HEIGHT. */
  function resize() {
    const element = textarea.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_INPUT_HEIGHT)}px`;
  }

  const busy = status === "submitted" || status === "streaming";

  /** Sends `text`, unless it is blank or a reply is still coming; true when it sent. */
  function send(text: string): boolean {
    if (!text.trim() || busy) return false;
    following.current = true;
    void sendMessage({ text });
    return true;
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    // While a reply streams the text stays in the box, to send once it ends.
    if (!send(input)) return;
    setInput("");
    requestAnimationFrame(resize);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      onSubmit(event);
    }
  }

  /**
   * Takes back the message the server refused with a 401: the last message, when it is
   * the user's and got no reply. Returns its text, or null when there is none.
   */
  function takeRefused(): string | null {
    const last = messages.at(-1);
    if (last?.role !== "user") return null;
    setMessages(messages.slice(0, -1));
    return last.parts
      .filter(isTextUIPart)
      .map((part) => part.text)
      .join("\n");
  }

  /** Saves the key, then sends again the message the server refused. */
  function onSaveKey(event: FormEvent) {
    event.preventDefault();
    const key = keyDraft.trim();
    if (!key) return;
    saveAccessKey(key);
    setKeyDraft("");
    setNeedsKey(false);
    const refused = takeRefused();
    if (refused !== null && !send(refused)) setInput(refused);
  }

  /** Closes the key form, putting the refused message back in the box to keep it. */
  function onCancelKey() {
    setKeyDraft("");
    setNeedsKey(false);
    const refused = takeRefused();
    if (refused !== null) setInput(refused);
  }

  return (
    <div
      className={cn(
        "flex h-[calc(100dvh-14rem)] min-h-96 flex-col gap-4",
        className,
      )}
    >
      <div
        ref={list}
        onScroll={onScroll}
        data-testid="messages"
        aria-live="polite"
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1"
      >
        {messages.length === 0 && (
          <p className="m-auto text-sm text-muted-foreground">
            Ask about a policy, or for a calculation.
          </p>
        )}
        {messages.map((message) => (
          <Message key={message.id} message={message} />
        ))}
        {status === "submitted" && (
          <span
            role="status"
            aria-label={`${assistant} is thinking`}
            className="size-2.5 rounded-full bg-muted-foreground motion-safe:animate-pulse"
          />
        )}
        {status === "error" && !needsKey && (
          <div
            role="alert"
            className="flex items-center gap-3 text-sm text-destructive"
          >
            <p>{failure}</p>
            {!limited && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => regenerate()}
              >
                Retry
              </Button>
            )}
          </div>
        )}
      </div>

      {needsKey ? (
        <form onSubmit={onSaveKey} className="flex flex-col gap-2">
          <label htmlFor={keyId} className="text-sm font-medium">
            This chat needs its access key.
          </label>
          <div className="flex gap-2">
            <Input
              id={keyId}
              type="password"
              autoComplete="off"
              value={keyDraft}
              onChange={(event) => setKeyDraft(event.target.value)}
            />
            <Button type="submit">Save key</Button>
            <Button type="button" variant="ghost" onClick={onCancelKey}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <form onSubmit={onSubmit} className="flex items-end gap-2">
          <Textarea
            ref={textarea}
            aria-label="Message"
            placeholder={`Message ${assistant}`}
            rows={1}
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              resize();
            }}
            onKeyDown={onKeyDown}
            className="max-h-[200px] min-h-10 resize-none"
          />
          {status === "streaming" ? (
            <Button type="button" variant="outline" onClick={() => stop()}>
              <Square aria-hidden /> Stop
            </Button>
          ) : (
            <Button type="submit" disabled={busy || !input.trim()}>
              <ArrowUp aria-hidden /> Send
            </Button>
          )}
        </form>
      )}
    </div>
  );
});
