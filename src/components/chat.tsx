"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, isTextUIPart } from "ai";
import { ArrowUp, Square } from "lucide-react";
import {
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

/** Where the access key is kept for the browser tab, so it is typed once per session. */
export const ACCESS_KEY_STORAGE = "workbot-chat-key";

/** How close to the bottom, in pixels, still counts as "at the bottom". */
const BOTTOM_SLACK = 32;

/** The tallest the message box grows, in pixels, before it scrolls. */
const MAX_INPUT_HEIGHT = 200;

function readKey(): string {
  try {
    return sessionStorage.getItem(ACCESS_KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

/**
 * The web chat with WorkBot, over `useChat` and `/api/chat`. The message list follows
 * the reply while the reader is at the bottom and stops when they scroll up. A pulsing
 * dot shows while the request waits, and a Stop button while the reply streams. Enter
 * sends; Shift+Enter adds a line. The chat's access key, asked for when the server
 * answers 401, is kept in sessionStorage and sent as `Authorization: Bearer <key>`.
 */
export function Chat() {
  const [needsKey, setNeedsKey] = useState(false);
  const [limited, setLimited] = useState(false);
  const [input, setInput] = useState("");
  const [keyDraft, setKeyDraft] = useState("");

  const [transport] = useState(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        headers: (): Record<string, string> => {
          const key = readKey();
          return key ? { Authorization: `Bearer ${key}` } : {};
        },
        // Reads the status before useChat sees the response: a 401 asks for the key, a
        // 429 says the hourly limit was reached.
        fetch: async (url, init) => {
          const response = await fetch(url, init);
          if (response.status === 401) setNeedsKey(true);
          setLimited(response.status === 429);
          return response;
        },
      }),
  );
  const { messages, setMessages, sendMessage, status, stop } = useChat({
    transport,
  });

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

  function send(text: string) {
    if (!text.trim() || busy) return;
    following.current = true;
    void sendMessage({ text });
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    send(input);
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

  /** Saves the key, then sends again the message the server refused. */
  function onSaveKey(event: FormEvent) {
    event.preventDefault();
    const key = keyDraft.trim();
    if (!key) return;
    try {
      sessionStorage.setItem(ACCESS_KEY_STORAGE, key);
    } catch {
      // Without storage the key can't be kept; the next request asks again.
    }
    setKeyDraft("");
    setNeedsKey(false);
    const last = messages.at(-1);
    if (last?.role === "user") {
      const text = last.parts
        .filter(isTextUIPart)
        .map((part) => part.text)
        .join("\n");
      setMessages(messages.slice(0, -1));
      send(text);
    }
  }

  return (
    <div className="flex h-[calc(100dvh-14rem)] min-h-96 flex-col gap-4">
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
            aria-label="WorkBot is thinking"
            className="size-2.5 animate-pulse rounded-full bg-muted-foreground"
          />
        )}
        {status === "error" && !needsKey && (
          <p role="alert" className="text-sm text-destructive">
            {limited
              ? "You reached the chat's hourly limit. Try again later."
              : "Something went wrong. Try again."}
          </p>
        )}
      </div>

      {needsKey ? (
        <form onSubmit={onSaveKey} className="flex flex-col gap-2">
          <label htmlFor="chat-key" className="text-sm font-medium">
            This chat needs its access key.
          </label>
          <div className="flex gap-2">
            <Input
              id="chat-key"
              type="password"
              autoComplete="off"
              value={keyDraft}
              onChange={(event) => setKeyDraft(event.target.value)}
            />
            <Button type="submit">Save key</Button>
          </div>
        </form>
      ) : (
        <form onSubmit={onSubmit} className="flex items-end gap-2">
          <Textarea
            ref={textarea}
            aria-label="Message"
            placeholder="Message WorkBot"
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
}
