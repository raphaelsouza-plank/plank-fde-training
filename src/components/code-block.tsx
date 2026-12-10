"use client";

import { Check, Copy } from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";

import { Button } from "@/components/ui/button";

/**
 * A code block with a Copy button, used by Markdown for every `pre`. The button copies
 * the block's textContent: the code itself, without the highlighting's markup.
 */
export function CodeBlock({ children, ...props }: ComponentProps<"pre">) {
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(pre.current?.textContent ?? "");
    setCopied(true);
    setTimeout(() => setCopied(false), 2_000);
  }

  return (
    <div className="group relative my-4">
      <pre
        {...props}
        ref={pre}
        className="overflow-x-auto rounded-lg border border-border bg-muted/50 p-4 font-mono text-sm leading-6"
      >
        {children}
      </pre>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        onClick={copy}
        aria-label={copied ? "Copied" : "Copy code"}
        className="absolute top-2 right-2 bg-background"
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      </Button>
    </div>
  );
}
