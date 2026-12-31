// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UIMessage } from "ai";
import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CONVERSATIONS_STORAGE,
  saveConversations,
  type Conversation,
} from "@/lib/conversations";

import { Conversations } from "./conversations";

// In the browser io() is already resolved; React's use() reads a fulfilled thenable.
vi.mock("next/cache", () => ({
  io: () => Object.assign(Promise.resolve(), { status: "fulfilled" }),
}));

const ask = (id: string, text: string): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});
const answer = (id: string, text: string): UIMessage => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
});

const REFUNDS: Conversation = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Refund limit",
  messages: [
    ask("m1", "Refund limit?"),
    answer("m2", "Up to two hundred dollars."),
  ],
  updatedAt: 2,
};
const TRAVEL: Conversation = {
  id: "22222222-2222-4222-8222-222222222222",
  title: "Travel class",
  messages: [
    ask("m3", "Travel class?"),
    answer("m4", "Economy for short flights."),
  ],
  updatedAt: 1,
};

/** A /api/chat reply streamed as one text answer, in several deltas. */
function reply(text: string) {
  const chunks = [
    { type: "start" },
    { type: "text-start", id: "t" },
    ...text.split(" ").map((word, i) => ({
      type: "text-delta",
      id: "t",
      delta: (i ? " " : "") + word,
    })),
    { type: "text-end", id: "t" },
    { type: "finish" },
  ];
  const body = chunks
    .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
    .join("");
  return new Response(`${body}data: [DONE]\n\n`, {
    headers: {
      "Content-Type": "text/event-stream",
      "x-vercel-ai-ui-message-stream": "v1",
    },
  });
}

let fetch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  fetch = vi.fn();
  // The server's copy of a conversation (GET /api/chat?id=…) is none here: these tests
  // see only the chat's own requests.
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    String(url).startsWith("/api/chat?")
      ? Promise.resolve(new Response(null, { status: 404 }))
      : (fetch as (url: string, init?: RequestInit) => Promise<Response>)(
          url,
          init,
        ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderConversations() {
  await act(async () => {
    render(
      <Suspense fallback={<p>Loading</p>}>
        <Conversations assistant="WorkBot" />
      </Suspense>,
    );
  });
}

const sidebar = () =>
  screen.getByRole("complementary", { name: "Conversations" });
const select = () =>
  screen.getByRole("combobox", { name: "Conversation" }) as HTMLSelectElement;

describe("Conversations", () => {
  it("lists the saved conversations in the sidebar and the phone select, with a new chat open", async () => {
    saveConversations([REFUNDS, TRAVEL]);
    await renderConversations();

    const items = within(sidebar()).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Refund limit",
      "Travel class",
    ]);
    expect(
      within(sidebar()).getByRole("button", { name: /new chat/i }),
    ).toBeDefined();
    expect([...select().options].map((option) => option.text)).toEqual([
      "New chat",
      "Refund limit",
      "Travel class",
    ]);
    // The sidebar's button, and the phone's next to the select.
    expect(screen.getAllByRole("button", { name: /new chat/i })).toHaveLength(
      2,
    );
    expect(
      screen.getByText("Ask about a policy, or for a calculation."),
    ).toBeDefined();
  });

  it("says there are no saved chats yet in an empty sidebar", async () => {
    await renderConversations();

    expect(sidebar().textContent).toContain("No saved chats yet.");
    expect(within(sidebar()).queryAllByRole("listitem")).toHaveLength(0);
  });

  it("opens a conversation with its messages, and switching shows only the other one's", async () => {
    saveConversations([REFUNDS, TRAVEL]);
    const user = userEvent.setup();
    await renderConversations();

    await user.click(
      within(sidebar()).getByRole("button", { name: "Refund limit" }),
    );
    expect(await screen.findByText("Up to two hundred dollars.")).toBeDefined();
    const current = within(sidebar()).getByRole("button", {
      name: "Refund limit",
    });
    expect(current.getAttribute("aria-current")).toBe("true");
    expect(current.className).toContain("aria-[current=true]:bg-muted");
    expect(
      within(sidebar())
        .getByRole("button", { name: "Travel class" })
        .getAttribute("aria-current"),
    ).toBeNull();
    expect(select().value).toBe(REFUNDS.id);

    await user.selectOptions(select(), TRAVEL.id);
    expect(await screen.findByText("Economy for short flights.")).toBeDefined();
    expect(screen.queryByText("Up to two hundred dollars.")).toBeNull();
  });

  it("saves the conversation once per reply, titled by its question, at the front", async () => {
    saveConversations([TRAVEL]);
    fetch.mockResolvedValue(reply("A support agent can refund up to $200."));
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const user = userEvent.setup();
    await renderConversations();

    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "How much can I refund?{Enter}",
    );
    await screen.findByText(/refund up to \$200/);

    await waitFor(() =>
      expect(
        setItem.mock.calls.filter(([key]) => key === CONVERSATIONS_STORAGE),
      ).toHaveLength(1),
    );
    const saved = JSON.parse(
      localStorage.getItem(CONVERSATIONS_STORAGE)!,
    ) as Conversation[];
    expect(saved.map((c) => c.title)).toEqual([
      "How much can I refund?",
      "Travel class",
    ]);
    expect(saved[0]!.messages).toHaveLength(2);

    // The request carries the conversation's id, which is what was saved.
    const body = JSON.parse(String(fetch.mock.calls[0]![1].body)) as {
      id: string;
    };
    expect(body.id).toBe(saved[0]!.id);
    expect(within(sidebar()).getAllByRole("listitem")[0]!.textContent).toBe(
      "How much can I refund?",
    );
  });

  it("New chat starts another conversation and keeps the saved one in the list", async () => {
    saveConversations([REFUNDS]);
    const user = userEvent.setup();
    await renderConversations();

    await user.click(
      within(sidebar()).getByRole("button", { name: "Refund limit" }),
    );
    await screen.findByText("Up to two hundred dollars.");
    const before = select().value;

    await user.click(
      within(sidebar()).getByRole("button", { name: /new chat/i }),
    );
    expect(screen.queryByText("Up to two hundred dollars.")).toBeNull();
    expect(select().value).not.toBe(before);
    expect(select().value).toMatch(/^[0-9a-f-]{36}$/);
    expect(within(sidebar()).getAllByRole("listitem")).toHaveLength(1);
  });

  it("keeps the open chat as it is when its first reply is saved", async () => {
    fetch.mockResolvedValue(reply("Up to $200 without approval."));
    const user = userEvent.setup();
    await renderConversations();

    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "Refund limit?{Enter}",
    );
    await screen.findByText(/without approval/);
    await waitFor(() =>
      expect(within(sidebar()).getAllByRole("listitem")).toHaveLength(1),
    );

    // Saving didn't reset or repeat the conversation on screen.
    expect(
      screen.getAllByText("Refund limit?", { selector: "p" }),
    ).toHaveLength(1);
    expect(screen.getAllByText(/without approval/)).toHaveLength(1);
    expect(screen.getByRole("textbox", { name: "Message" })).toBeDefined();
  });

  it("says when the conversation couldn't be saved", async () => {
    fetch.mockResolvedValue(reply("Up to $200."));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const user = userEvent.setup();
    await renderConversations();

    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "Refund limit?{Enter}",
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /couldn.t be saved/,
    );
  });
});

describe("Continue on your phone", () => {
  it("makes a code for the open conversation", async () => {
    saveConversations([REFUNDS, TRAVEL]);
    const link = vi.fn(async (chatId: string) => ({
      code: "K7PQ2XRM",
      expiresAt: chatId,
    }));
    await act(async () => {
      render(
        <Suspense fallback={<p>Loading</p>}>
          <Conversations assistant="WorkBot" link={link} phone="+15105550100" />
        </Suspense>,
      );
    });

    await userEvent.click(
      within(sidebar()).getByRole("button", { name: "Travel class" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Continue on your phone" }),
    );

    expect(link).toHaveBeenCalledWith(TRAVEL.id);
    expect(await screen.findByText("link K7PQ2XRM")).toBeTruthy();
  });

  it("isn't shown without a way to make a code", async () => {
    await renderConversations();
    expect(
      screen.queryByRole("button", { name: "Continue on your phone" }),
    ).toBeNull();
  });
});
