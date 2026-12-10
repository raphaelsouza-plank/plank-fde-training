import type { DynamicToolUIPart, ToolUIPart } from "ai";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ToolCall, toolCallStatus } from "./tool-call";

const base = {
  type: "tool-calculator",
  toolCallId: "call-1",
} as const;

const running = {
  ...base,
  state: "input-available",
  input: { expression: "1234 * 5678" },
} as ToolUIPart;
const done = {
  ...base,
  state: "output-available",
  input: { expression: "1234 * 5678" },
  output: "7006652",
} as ToolUIPart;
const failed = {
  ...base,
  state: "output-error",
  input: { expression: "2 +" },
  errorText: "calculator failed: unexpected end",
} as ToolUIPart;

describe("ToolCall", () => {
  it("is collapsible, named by the tool, and labelled by its state", () => {
    const html = renderToStaticMarkup(<ToolCall part={done} />);
    expect(html).toMatch(/^<details[^>]*data-status="done"/);
    expect(html).not.toMatch(/^<details[^>]* open/);
    expect(html).toMatch(/<summary.*calculator.*Done.*<\/summary>/);
  });

  it("shows the input while the tool runs", () => {
    const html = renderToStaticMarkup(<ToolCall part={running} />);
    expect(html).toContain("Running");
    expect(html).toContain("Input");
    expect(html).toContain("&quot;expression&quot;: &quot;1234 * 5678&quot;");
  });

  it("shows the output once it is done, not the input", () => {
    const html = renderToStaticMarkup(<ToolCall part={done} />);
    expect(html).toContain("Output");
    expect(html).toContain("7006652");
    expect(html).not.toContain("expression");
  });

  it("shows the error when it failed", () => {
    const html = renderToStaticMarkup(<ToolCall part={failed} />);
    expect(html).toContain("Failed");
    expect(html).toContain("Error");
    expect(html).toContain("calculator failed: unexpected end");
  });

  it("maps every state to running, done or failed, dynamic tools included", () => {
    expect(
      toolCallStatus({ ...base, state: "input-streaming" } as ToolUIPart),
    ).toBe("running");
    expect(toolCallStatus(running)).toBe("running");
    expect(toolCallStatus(done)).toBe("done");
    expect(toolCallStatus(failed)).toBe("failed");
    const dynamic = {
      type: "dynamic-tool",
      toolName: "lookup",
      toolCallId: "call-2",
      state: "output-available",
      input: {},
      output: { found: true },
    } as DynamicToolUIPart;
    const html = renderToStaticMarkup(<ToolCall part={dynamic} />);
    expect(html).toContain("lookup");
    expect(html).toContain("&quot;found&quot;: true");
  });
});
