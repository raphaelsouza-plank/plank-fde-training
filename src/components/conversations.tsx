"use client";

import type { UIMessage } from "ai";
import { Plus } from "lucide-react";
import { io } from "next/cache";
import { use, useCallback, useState, useSyncExternalStore } from "react";

import { Chat } from "@/components/chat";
import { LinkCode } from "@/components/link-code";
import { type LinkResult } from "@/lib/channel-names";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  getConversations,
  getServerConversations,
  saveConversations,
  subscribe,
  upsertConversation,
} from "@/lib/conversations";

/**
 * The chat with its saved conversations: a sidebar list on wide screens, or a select and
 * a New chat button on a phone, next to the open Chat. Each reply saves the conversation
 * to this browser (src/lib/conversations.ts), titled by its first question.
 *
 * With `link`, "Continue on your phone" under the chat makes a code that links a phone
 * to the open conversation, with links to WhatsApp and the SMS app when the assistant
 * has a `phone`.
 */
export function Conversations({
  assistant,
  link,
  phone,
}: {
  assistant: string;
  link?: (chatId: string) => Promise<LinkResult>;
  phone?: string | null;
}) {
  // A new conversation's id is random, so it must not be decided while /chat prerenders,
  // or every visitor would share the one baked into the page: io() suspends there, and
  // the page's Suspense boundary ships the fallback instead.
  use(io());
  // The open conversation, and the messages it opened with. Those are taken once, when it
  // opens, so saving its replies doesn't hand Chat new props mid-conversation.
  const [open, setOpen] = useState<{ id: string; messages?: UIMessage[] }>(
    () => ({ id: crypto.randomUUID() }),
  );
  const activeId = open.id;
  const [saveFailed, setSaveFailed] = useState(false);

  const conversations = useSyncExternalStore(
    subscribe,
    getConversations,
    getServerConversations,
  );
  const active = conversations.find(
    (conversation) => conversation.id === activeId,
  );

  const onMessages = useCallback(
    (messages: UIMessage[]) =>
      setSaveFailed(
        !saveConversations(
          upsertConversation(getConversations(), { id: activeId, messages }),
        ),
      ),
    [activeId],
  );

  function openConversation(id: string) {
    const conversation = getConversations().find((entry) => entry.id === id);
    setSaveFailed(false);
    setOpen({ id, messages: conversation?.messages });
  }

  const newChat = () => {
    setSaveFailed(false);
    setOpen({ id: crypto.randomUUID() });
  };

  return (
    <div className="flex gap-6">
      <aside
        aria-label="Conversations"
        className="hidden w-56 shrink-0 md:block"
      >
        <Button variant="outline" className="w-full" onClick={newChat}>
          <Plus aria-hidden /> New chat
        </Button>
        {conversations.length === 0 ? (
          <p className="mt-4 px-3 text-sm text-muted-foreground">
            No saved chats yet.
          </p>
        ) : (
          <ul className="mt-4 flex flex-col gap-1">
            {conversations.map((conversation) => (
              <li key={conversation.id}>
                <button
                  type="button"
                  onClick={() => openConversation(conversation.id)}
                  // A button within this page, so the current item, not a page.
                  aria-current={
                    conversation.id === activeId ? "true" : undefined
                  }
                  className="w-full truncate rounded-md px-3 py-2 text-left text-sm hover:bg-muted aria-[current=true]:bg-muted aria-[current=true]:font-medium"
                >
                  {conversation.title}
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <div className="min-w-0 flex-1">
        <div className="mb-4 flex gap-2 md:hidden">
          <NativeSelect
            aria-label="Conversation"
            className="min-w-0 flex-1"
            value={activeId}
            onChange={(event) => openConversation(event.target.value)}
          >
            {!active && (
              <NativeSelectOption value={activeId}>New chat</NativeSelectOption>
            )}
            {conversations.map((conversation) => (
              <NativeSelectOption key={conversation.id} value={conversation.id}>
                {conversation.title}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button variant="outline" onClick={newChat} aria-label="New chat">
            <Plus aria-hidden />
          </Button>
        </div>

        {saveFailed && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            This conversation couldn&apos;t be saved in this browser: its
            storage is full or blocked.
          </p>
        )}

        {/* Keyed by the conversation, so one useChat never holds two of them. */}
        <Chat
          assistant={assistant}
          key={activeId}
          id={activeId}
          initialMessages={open.messages}
          onMessages={onMessages}
        />

        {link && (
          <div className="mt-4 rounded-lg border border-border p-4">
            {/* Keyed by the conversation: a code shown is for the open one only. */}
            <LinkCode
              key={activeId}
              label="Continue on your phone"
              where="from your phone"
              link={() => link(activeId)}
              phone={phone}
            />
          </div>
        )}
      </div>
    </div>
  );
}
