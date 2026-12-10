import type { UIMessage } from "ai";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Message } from "./message";

describe("Message", () => {
  it("shows a user message as a bubble of plain text", () => {
    const message: UIMessage = {
      id: "m1",
      role: "user",
      parts: [{ type: "text", text: "What is **1234 * 5678**?" }],
    };
    const html = renderToStaticMarkup(<Message message={message} />);
    expect(html).toMatch(/data-role="user"/);
    expect(html).toContain("rounded-2xl");
    // Plain text, not Markdown.
    expect(html).toContain("**1234 * 5678**");
    expect(html).not.toContain("<strong");
  });

  it("shows an assistant message's text as Markdown and each tool part as a ToolCall, in order", () => {
    const message: UIMessage = {
      id: "m2",
      role: "assistant",
      parts: [
        {
          type: "tool-calculator",
          toolCallId: "call-1",
          state: "output-available",
          input: { expression: "1234 * 5678" },
          output: "7006652",
        },
        { type: "text", text: "1234 × 5678 = **7,006,652**." },
      ],
    };
    const html = renderToStaticMarkup(<Message message={message} />);
    expect(html).toMatch(/data-role="assistant"/);
    expect(html).toContain("<strong");
    expect(html).toContain("7,006,652");
    expect(html.indexOf("<details")).toBeLessThan(html.indexOf("<strong"));
    expect(html).toContain("calculator");
  });
});
