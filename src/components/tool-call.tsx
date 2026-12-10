import { getToolOrDynamicToolName, type ToolUIPart } from "ai";
import { CircleAlert, CircleCheck, LoaderCircle } from "lucide-react";

import type { DynamicToolUIPart } from "ai";

export type ToolPart = ToolUIPart | DynamicToolUIPart;

export type ToolCallStatus = "running" | "done" | "failed";

/** The label a tool call shows for each status. */
export const TOOL_CALL_LABELS: Record<ToolCallStatus, string> = {
  running: "Running",
  done: "Done",
  failed: "Failed",
};

/** Where a tool part is: still running, done with an output, or failed. */
export function toolCallStatus(part: ToolPart): ToolCallStatus {
  switch (part.state) {
    case "output-available":
      return "done";
    case "output-error":
    case "output-denied":
      return "failed";
    default:
      return "running";
  }
}

/** A value as readable text: strings as they are, anything else as indented JSON. */
function show(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2) ?? "";
}

const ICONS = {
  running: <LoaderCircle aria-hidden className="size-4 animate-spin" />,
  done: <CircleCheck aria-hidden className="size-4 text-emerald-600" />,
  failed: <CircleAlert aria-hidden className="size-4 text-destructive" />,
};

/**
 * One tool call in an assistant message, collapsed to its name and status: the input
 * while the tool runs, then its output, or its error when it failed.
 */
export function ToolCall({ part }: { part: ToolPart }) {
  const status = toolCallStatus(part);
  const [heading, body] =
    status === "running"
      ? ["Input", show(part.input)]
      : status === "done"
        ? ["Output", show(part.output)]
        : ["Error", part.errorText ?? "The tool call was denied."];

  return (
    <details
      data-status={status}
      className="my-2 rounded-lg border border-border text-sm"
    >
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 select-none">
        {ICONS[status]}
        <span className="font-mono">{getToolOrDynamicToolName(part)}</span>
        <span className="text-muted-foreground">
          {TOOL_CALL_LABELS[status]}
        </span>
      </summary>
      <div className="border-t border-border px-3 py-2">
        <p className="text-xs font-medium text-muted-foreground">{heading}</p>
        <pre className="mt-1 overflow-x-auto font-mono text-xs leading-5 whitespace-pre-wrap">
          {body}
        </pre>
      </div>
    </details>
  );
}
