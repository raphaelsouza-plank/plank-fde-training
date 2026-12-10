import { isTextUIPart, isToolUIPart, type UIMessage } from "ai";

import { Markdown } from "@/components/markdown";
import { ToolCall } from "@/components/tool-call";

/**
 * One chat message: the user's as a bubble of plain text, WorkBot's as Markdown for its
 * text parts and a collapsible ToolCall for each tool it used, in the order they came.
 */
export function Message({ message }: { message: UIMessage }) {
  if (message.role === "user") {
    const text = message.parts
      .filter(isTextUIPart)
      .map((part) => part.text)
      .join("\n");
    return (
      <div data-role="user" className="flex justify-end">
        <p className="max-w-[80%] rounded-2xl bg-primary px-4 py-2 whitespace-pre-wrap text-primary-foreground">
          {text}
        </p>
      </div>
    );
  }

  return (
    <div data-role="assistant" className="min-w-0">
      {message.parts.map((part, index) =>
        isTextUIPart(part) ? (
          <Markdown key={index}>{part.text}</Markdown>
        ) : isToolUIPart(part) ? (
          <ToolCall key={part.toolCallId} part={part} />
        ) : null,
      )}
    </div>
  );
}
