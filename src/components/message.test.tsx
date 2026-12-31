// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { UIMessage } from "ai";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { Message } from "./message";

afterEach(cleanup);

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

  it("shows an assistant message's text as Markdown and each tool part as a ToolCall, in order", async () => {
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
    // At first the text shows as it is, while Markdown loads.
    const first = renderToStaticMarkup(<Message message={message} />);
    expect(first).toContain("1234 × 5678 = **7,006,652**.");
    expect(first.indexOf("<details")).toBeLessThan(
      first.indexOf("**7,006,652**"),
    );

    // Then as Markdown, after the tool call.
    const { container } = render(<Message message={message} />);
    const strong = await screen.findByText("7,006,652");
    expect(strong.tagName).toBe("STRONG");
    const html = container.innerHTML;
    expect(html).toMatch(/data-role="assistant"/);
    expect(html.indexOf("<details")).toBeLessThan(html.indexOf("<strong"));
    expect(html).toContain("calculator");
  });

  it("labels a message that came by another channel, and not one from the web", () => {
    const by = (channel: string | null, role: "user" | "assistant") =>
      renderToStaticMarkup(
        <Message
          message={{
            id: "m1",
            role,
            parts: [{ type: "text", text: "Hi" }],
            ...(channel ? { metadata: { channel } } : {}),
          }}
        />,
      );

    expect(by("whatsapp", "user")).toContain("via WhatsApp");
    expect(by("sms", "assistant")).toContain("via SMS");
    expect(by("web", "user")).not.toContain("via ");
    expect(by(null, "assistant")).not.toContain("via ");
    expect(by("fax", "user")).not.toContain("via ");
  });
});
