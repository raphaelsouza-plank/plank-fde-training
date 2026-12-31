// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CONVERSATIONS_STORAGE } from "@/lib/conversations";

import { ConsoleAssistant } from "./console-assistant";

// io() waits for a request in Next.js; in a test there is nothing to wait for.
vi.mock("next/cache", () => ({ io: () => Promise.resolve() }));

/** A /api/chat reply: a UI message stream with one short answer. */
function reply() {
  const events = [
    { type: "start" },
    { type: "start-step" },
    { type: "text-start", id: "t" },
    { type: "text-delta", id: "t", delta: "Hello from the console." },
    { type: "text-end", id: "t" },
    { type: "finish-step" },
    { type: "finish" },
  ];
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") +
      "data: [DONE]\n\n",
    {
      headers: {
        "Content-Type": "text/event-stream",
        "x-vercel-ai-ui-message-stream": "v1",
      },
    },
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function renderAssistant() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <ConsoleAssistant assistant="WorkBot" />
      </Suspense>,
    );
  });
}

/** The chat's own requests, the POSTs: the GET for a conversation's server copy left out. */
const posts = (fetch: ReturnType<typeof vi.fn>) =>
  (fetch.mock.calls as unknown as [string, RequestInit | undefined][]).filter(
    ([, init]) => init?.method === "POST",
  ) as [string, RequestInit][];

describe("ConsoleAssistant", () => {
  it("answers in its own conversation, which never joins /chat's saved list", async () => {
    const fetch = vi.fn(async () => reply());
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    await renderAssistant();

    await user.type(screen.getByRole("textbox"), "Hi{Enter}");

    expect(await screen.findByText("Hello from the console.")).toBeDefined();
    const [, init] = posts(fetch)[0]!;
    expect(JSON.parse(String(init.body)).id).toMatch(/^[0-9a-f-]{36}$/);
    expect(localStorage.getItem(CONVERSATIONS_STORAGE)).toBeNull();
  });

  it("starts a new conversation on each visit", async () => {
    const fetch = vi.fn(async () => reply());
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();

    await renderAssistant();
    await user.type(screen.getByRole("textbox"), "Hi{Enter}");
    await screen.findByText("Hello from the console.");
    cleanup();

    await renderAssistant();
    expect(screen.queryByText("Hello from the console.")).toBeNull();
    await user.type(screen.getByRole("textbox"), "Again{Enter}");
    await screen.findByText("Hello from the console.");

    const ids = posts(fetch).map(
      ([, init]) => JSON.parse(String(init.body)).id,
    );
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });
});
