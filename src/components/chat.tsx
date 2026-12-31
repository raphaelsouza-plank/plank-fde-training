"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { ArrowUp, Square } from "lucide-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";

import { Message } from "@/components/message";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MODEL_UNAVAILABLE } from "@/lib/chat-errors";
import { cn } from "@/lib/utils";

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
 * The server's copy of chat `id` (GET /api/chat), or null when it has none for this
 * person or can't be reached: the browser's copy then stands.
 */
async function loadServerCopy(id: string): Promise<UIMessage[] | null> {
  try {
    const response = await fetch(`/api/chat?id=${encodeURIComponent(id)}`);
    if (!response.ok) return null;
    const body: unknown = await response.json();
    const messages = (body as { messages?: unknown } | null)?.messages;
    // The shape useChat needs, checked rather than taken on trust.
    const fits =
      Array.isArray(messages) &&
      messages.length > 0 &&
      messages.every(
        (message) =>
          typeof message?.id === "string" &&
          ["system", "user", "assistant"].includes(message?.role) &&
          Array.isArray(message?.parts),
      );
    return fits ? (messages as UIMessage[]) : null;
  } catch {
    return null;
  }
}

/**
 * The web chat with WorkBot, over `useChat` and `/api/chat`. The message list follows
 * the reply while the reader is at the bottom and stops when they scroll up. A pulsing
 * dot shows while the request waits, and a Stop button while the reply streams. Enter
 * sends; Shift+Enter adds a line. A 429 shows the server's own message: which limit
 * was reached, and when to try again.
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
  // A 429's message from the server: which limit was reached, and when to try again.
  const [limited, setLimited] = useState<string | null>(null);
  const [input, setInput] = useState("");

  const [transport] = useState(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        // Reads the status before useChat sees the response: a 429 shows the server's
        // message, the hourly or the 5-minute limit.
        fetch: async (url, init) => {
          const response = await fetch(url, init);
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
    sendMessage,
    regenerate,
    setMessages,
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

  // On opening a conversation, the server's copy replaces this browser's: it holds the
  // turns taken on other channels. None (a new chat, someone else's id, a failed read)
  // leaves the browser's as it is, and a question sent meanwhile keeps its messages.
  // Whether nothing is being sent or streamed, for the server copy below.
  const ready = useRef(true);
  useEffect(() => {
    ready.current = status === "ready";
  }, [status]);
  // Read once per conversation. It replaces this browser's copy only while nothing is
  // being sent or streamed, and only when it holds the browser's newest message, so an
  // older server copy (a save that failed) never hides a turn shown here.
  useEffect(() => {
    if (!id) return;
    let open = true;
    loadServerCopy(id).then((stored) => {
      if (!open || !stored || !ready.current) return;
      const ids = new Set(stored.map((message) => message.id));
      setMessages((current) => {
        const newest = current.at(-1);
        return !newest || ids.has(newest.id) ? stored : current;
      });
    });
    return () => {
      open = false;
    };
  }, [id, setMessages]);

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
        {status === "error" && (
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
    </div>
  );
});
