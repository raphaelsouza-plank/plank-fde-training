"use client";

import { createSpecStreamCompiler, type Spec } from "@json-render/core";
import { RotateCcw, Sparkles, Square } from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { accessKeyHeaders, saveAccessKey } from "@/lib/access-key";

// The renderer (json-render and the 22 components) loads once a page arrives, not with
// the page itself.
const GeneratedUI = lazy(() =>
  import("@/components/generated-ui").then((module) => ({
    default: module.GeneratedUI,
  })),
);

/** The assistant's take on three common generated views. */
export const EXAMPLES = [
  {
    label: "Operations dashboard",
    prompt:
      "An operations dashboard of the requests: the totals, open requests by team and by priority, and the latest requests in a table.",
  },
  {
    label: "Request intake form",
    prompt:
      "A form to file a new request: a title, details, the team and a priority, with a button that files it.",
  },
  {
    label: "Request timeline",
    prompt:
      "A timeline of the latest requests, newest first, each with its team, priority and status.",
  },
] as const;

/** Shown when a reply ends without a page: a text stream carries no error event. */
export const NO_PAGE =
  "No page came back. Try asking again, or in other words.";

/** Shown when an edit brings no change: the page on screen stays as it was. */
export const NO_CHANGE =
  "No change came back. Try asking again, or in other words.";

type Status = "idle" | "streaming" | "done";

/**
 * Why the assistant refused a request (a 400): the first issue's message, which says what was
 * wrong, or the error, or a general line when the body can't be read.
 */
async function refusedReason(
  response: Response,
  assistant: string,
): Promise<string> {
  try {
    const body = (await response.json()) as {
      error?: unknown;
      issues?: { message?: unknown }[];
    };
    const reason = body.issues?.[0]?.message ?? body.error;
    if (typeof reason === "string" && reason.trim()) {
      return `${assistant} couldn't use that: ${reason}`;
    }
  } catch {
    // Not JSON: fall through.
  }
  return `${assistant} couldn't use that request. Try again, or in other words.`;
}

/** The page so far: compiled from the patches as they stream in. */
function hasPage(spec: Spec | null): spec is Spec {
  return Boolean(spec?.root && spec.elements?.[spec.root]);
}

/**
 * Asks the assistant for a page and draws it as it streams in. The reader picks an example or
 * types a request; with a page on screen, the next request edits it (the page goes along
 * with it), and Start over begins a new one. A reply with no page says so. The chat's
 * access key, asked for on a 401, goes along as a Bearer token.
 */
export function Generator({ assistant }: { assistant: string }) {
  const [input, setInput] = useState("");
  const [spec, setSpec] = useState<Spec | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState<string | null>(null);
  // The request that needs the access key: its prompt, and the page it edits, if any.
  const [needsKey, setNeedsKey] = useState<{
    prompt: string;
    base: Spec | null;
  } | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const controller = useRef<AbortController | null>(null);

  // Leaving the page stops a request still streaming.
  useEffect(() => () => controller.current?.abort(), []);

  const streaming = status === "streaming";
  const editing = hasPage(spec);

  /** Streams a page for `prompt`; with `base`, as an edit of that page. */
  async function generate(prompt: string, base: Spec | null) {
    if (!prompt.trim() || streaming) return;
    setMessage(null);
    setStatus("streaming");
    controller.current = new AbortController();

    let response: Response;
    try {
      response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...accessKeyHeaders() },
        body: JSON.stringify(base ? { prompt, currentSpec: base } : { prompt }),
        signal: controller.current.signal,
      });
    } catch {
      setStatus("done");
      // A Stop before the reply started is the reader's choice, not an error.
      if (!controller.current.signal.aborted) {
        setMessage(`${assistant} couldn't be reached. Try again.`);
      }
      return;
    }

    if (response.status === 401) {
      setStatus("done");
      setNeedsKey({ prompt, base });
      return;
    }
    if (!response.ok || !response.body) {
      setStatus("done");
      setMessage(
        response.status === 429
          ? "You reached the hourly limit for chats and views. Try again later."
          : response.status === 400
            ? await refusedReason(response, assistant)
            : "Something went wrong. Try again.",
      );
      return;
    }

    setInput("");
    // A new page replaces the old one only now that it is on its way.
    if (!base) setSpec(null);
    const compiler = createSpecStreamCompiler<Spec>();
    if (base) compiler.reset(structuredClone(base));
    const reader = response.body
      .pipeThrough(new TextDecoderStream())
      .getReader();
    let patches = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const { result, newPatches } = compiler.push(value);
        if (newPatches.length > 0) {
          patches += newPatches.length;
          setSpec({ ...result });
        }
      }
      // A last line without a newline.
      const { result, newPatches } = compiler.push("\n");
      if (newPatches.length > 0) {
        patches += newPatches.length;
        setSpec({ ...result });
      }
    } catch {
      // Stopped, or the connection dropped: keep what came.
    }

    setStatus("done");
    const final = compiler.getResult();
    if (base && patches === 0) setMessage(NO_CHANGE);
    else if (patches === 0 || !hasPage(final)) setMessage(NO_PAGE);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void generate(input, editing ? spec : null);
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

  function startOver() {
    setSpec(null);
    setMessage(null);
    setInput("");
  }

  function onSaveKey(event: FormEvent) {
    event.preventDefault();
    const key = keyDraft.trim();
    if (!key || needsKey === null) return;
    saveAccessKey(key);
    const { prompt, base } = needsKey;
    setKeyDraft("");
    setNeedsKey(null);
    void generate(prompt, base);
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Examples">
        {EXAMPLES.map((example) => (
          <Button
            key={example.label}
            type="button"
            variant="outline"
            disabled={streaming}
            onClick={() => {
              setInput(example.prompt);
              void generate(example.prompt, null);
            }}
          >
            {example.label}
          </Button>
        ))}
      </div>

      {needsKey !== null ? (
        <form onSubmit={onSaveKey} className="flex flex-col gap-2">
          <label htmlFor="generator-key" className="text-sm font-medium">
            Dashboards need the chat&apos;s access key.
          </label>
          <div className="flex gap-2">
            <Input
              id="generator-key"
              type="password"
              autoComplete="off"
              value={keyDraft}
              onChange={(event) => setKeyDraft(event.target.value)}
            />
            <Button type="submit">Save key</Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setNeedsKey(null)}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <form onSubmit={onSubmit} className="flex flex-col gap-2">
          <Textarea
            aria-label="What should the page show?"
            placeholder={
              editing
                ? 'Change this page, such as "make the chart a pie"'
                : "Describe a page, such as a dashboard of open requests by team"
            }
            rows={3}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="flex gap-2">
            {streaming ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => controller.current?.abort()}
              >
                <Square aria-hidden /> Stop
              </Button>
            ) : (
              <Button type="submit" disabled={!input.trim()}>
                <Sparkles aria-hidden />{" "}
                {editing ? "Change the page" : "Build the page"}
              </Button>
            )}
            {editing && !streaming && (
              <Button type="button" variant="ghost" onClick={startOver}>
                <RotateCcw aria-hidden /> Start over
              </Button>
            )}
          </div>
        </form>
      )}

      {streaming && !hasPage(spec) && (
        <p role="status" className="text-sm text-muted-foreground">
          {assistant} is building the page…
        </p>
      )}
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}

      {hasPage(spec) && (
        <div
          className="rounded-xl border border-border p-6"
          aria-busy={streaming}
        >
          <Suspense
            fallback={
              <p className="text-sm text-muted-foreground">Drawing the page…</p>
            }
          >
            <GeneratedUI
              spec={spec}
              loading={streaming}
              assistant={assistant}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
