import { isTextUIPart, isToolUIPart, type UIMessage } from "ai";
import { lazy, memo, Suspense } from "react";

import { ToolCall } from "@/components/tool-call";
import { CHANNEL_NAMES, channelOf } from "@/lib/channel-names";

// Markdown brings react-markdown and the highlighter's languages, the chat's largest
// chunk: it loads after the page, and a reply shows as plain text until it arrives.
const Markdown = lazy(() =>
  import("@/components/markdown").then((module) => ({
    default: module.Markdown,
  })),
);

/**
 * One chat message: the user's as a bubble of plain text, WorkBot's as Markdown for its
 * text parts and a collapsible ToolCall for each tool it used, in the order they came.
 * A message that came by another channel than the web (WhatsApp, SMS, …) says so under
 * it. Memoized: useChat keeps a finished message's object, so while a reply streams only
 * that reply renders again, not the whole conversation.
 */
export const Message = memo(function Message({
  message,
}: {
  message: UIMessage;
}) {
  const channel = channelOf(message);
  const via =
    channel && channel !== "web" ? (
      <p className="mt-1 text-xs text-muted-foreground">
        via {CHANNEL_NAMES[channel]}
      </p>
    ) : null;
  if (message.role === "user") {
    const text = message.parts
      .filter(isTextUIPart)
      .map((part) => part.text)
      .join("\n");
    return (
      <div data-role="user" className="flex flex-col items-end">
        <p className="max-w-[80%] rounded-2xl bg-primary px-4 py-2 whitespace-pre-wrap text-primary-foreground">
          {text}
        </p>
        {via}
      </div>
    );
  }

  return (
    <div data-role="assistant" className="min-w-0">
      {message.parts.map((part, index) =>
        isTextUIPart(part) ? (
          <Suspense
            key={index}
            fallback={
              <p className="my-4 leading-7 whitespace-pre-wrap">{part.text}</p>
            }
          >
            <Markdown>{part.text}</Markdown>
          </Suspense>
        ) : isToolUIPart(part) ? (
          <ToolCall key={part.toolCallId} part={part} />
        ) : null,
      )}
      {via}
    </div>
  );
});
