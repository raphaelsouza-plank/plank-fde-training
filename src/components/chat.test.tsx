// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Chat } from "./chat";

/**
 * A fake /api/chat reply: a UI message stream the test writes chunk by chunk, so it can
 * look at the chat between chunks.
 */
function streamed() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const response = new Response(body, {
    headers: {
      "Content-Type": "text/event-stream",
      "x-vercel-ai-ui-message-stream": "v1",
    },
  });
  return {
    response,
    async send(chunk: object) {
      await act(async () => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`),
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    async end() {
      await act(async () => {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
  };
}

/** The calls the chat made to fetch: their headers, their body and their signal. */
function requests(fetch: ReturnType<typeof vi.fn>) {
  return fetch.mock.calls.map((call) => {
    const init = call[1] as RequestInit;
    return {
      authorization: new Headers(init.headers).get("Authorization"),
      body: JSON.parse(String(init.body)) as {
        messages: { role: string; parts: { type: string; text?: string }[] }[];
      },
      signal: init.signal,
    };
  });
}

/** The text of the last message a request sent. */
const lastText = (request: ReturnType<typeof requests>[number]) =>
  request.body.messages.at(-1)!.parts.find((part) => part.type === "text")
    ?.text;

let fetch: ReturnType<typeof vi.fn>;

beforeEach(() => {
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
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const box = () => screen.getByRole("textbox", { name: "Message" });

describe("Chat input", () => {
  it("sends on Enter, and adds a new line on Shift+Enter", async () => {
    const reply = streamed();
    fetch.mockResolvedValue(reply.response);
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" />);

    await user.type(box(), "Hi{Shift>}{Enter}{/Shift}there");
    expect(fetch).not.toHaveBeenCalled();
    expect(box()).toHaveProperty("value", "Hi\nthere");

    await user.keyboard("{Enter}");
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(lastText(requests(fetch)[0]!)).toBe("Hi\nthere");
    expect(box()).toHaveProperty("value", "");
  });

  it("keeps the typed text when Enter is pressed while a reply streams", async () => {
    const reply = streamed();
    fetch.mockResolvedValue(reply.response);
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" />);

    await user.type(box(), "First{Enter}");
    await reply.send({ type: "start" });
    await reply.send({ type: "text-start", id: "t" });
    await reply.send({ type: "text-delta", id: "t", delta: "Working" });

    await user.type(box(), "Second{Enter}");
    expect(box()).toHaveProperty("value", "Second");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("grows with its content, up to a limit", async () => {
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" />);
    let height = 80;
    Object.defineProperty(box(), "scrollHeight", {
      configurable: true,
      get: () => height,
    });

    await user.type(box(), "a");
    expect(box().style.height).toBe("80px");

    height = 500;
    await user.type(box(), "b");
    expect(box().style.height).toBe("200px");
  });
});

describe("Chat status", () => {
  it("shows a pulsing dot while the request is pending", async () => {
    fetch.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" />);

    await user.type(box(), "Hello{Enter}");

    const dot = await screen.findByRole("status", {
      name: "WorkBot is thinking",
    });
    expect(dot.className).toContain("motion-safe:animate-pulse");
    expect(dot.className).not.toMatch(/(^|\s)animate-pulse/);
    expect(screen.queryByRole("button", { name: /stop/i })).toBeNull();
  });

  it("shows a Stop button while the reply streams, which stops it", async () => {
    const reply = streamed();
    fetch.mockResolvedValue(reply.response);
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" />);

    await user.type(box(), "Hello{Enter}");
    await reply.send({ type: "start" });
    await reply.send({ type: "text-start", id: "t" });
    await reply.send({ type: "text-delta", id: "t", delta: "Hi **there**" });

    expect(await screen.findByText("there")).toBeDefined();
    expect(
      screen.queryByRole("status", { name: "WorkBot is thinking" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: /stop/i }));

    expect(requests(fetch)[0]!.signal?.aborted).toBe(true);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /stop/i })).toBeNull(),
    );
  });
});

describe("Chat scrolling", () => {
  it("follows the stream at the bottom, and stops when the reader scrolls up", async () => {
    const reply = streamed();
    fetch.mockResolvedValue(reply.response);
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" />);
    const list = screen.getByTestId("messages");
    let height = 500;
    Object.defineProperty(list, "scrollHeight", {
      configurable: true,
      get: () => height,
    });
    Object.defineProperty(list, "clientHeight", {
      configurable: true,
      get: () => 100,
    });

    await user.type(box(), "Tell me a story{Enter}");
    await reply.send({ type: "start" });
    await reply.send({ type: "text-start", id: "t" });
    await reply.send({ type: "text-delta", id: "t", delta: "Once" });
    expect(list.scrollTop).toBe(500);

    // The reader scrolls up: the list stays where they are.
    list.scrollTop = 100;
    fireEvent.scroll(list);
    height = 800;
    await reply.send({ type: "text-delta", id: "t", delta: " upon" });
    expect(list.scrollTop).toBe(100);

    // Back at the bottom, it follows again.
    list.scrollTop = 700;
    fireEvent.scroll(list);
    height = 900;
    await reply.send({ type: "text-delta", id: "t", delta: " a time" });
    expect(list.scrollTop).toBe(900);
  });
});

describe("Chat limits", () => {
  it("sends no Authorization header, whatever the tab's storage holds", async () => {
    sessionStorage.setItem("workbot-chat-key", "old-key");
    fetch.mockResolvedValue(streamed().response);
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" />);

    await user.type(box(), "Hello{Enter}");
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(requests(fetch)[0]!.authorization).toBeNull();
  });

  it.each([
    "Too many messages: at most 20 in 5 minutes. Try again in 285 seconds.",
    "At most 10 chats and views an hour; try again later.",
  ])("shows a 429's own message: %s", async (error) => {
    fetch.mockResolvedValueOnce(
      Response.json({ error, issues: [] }, { status: 429 }),
    );
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" />);

    await user.type(box(), "Hi{Enter}");

    expect((await screen.findByRole("alert")).textContent).toBe(error);
  });
});

describe("Chat onMessages", () => {
  it("reports the messages once per reply, when it ends, not once per token", async () => {
    const reply = streamed();
    fetch.mockResolvedValue(reply.response);
    const onMessages = vi.fn();
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" id="c1" onMessages={onMessages} />);

    await user.type(box(), "Count to three{Enter}");
    await reply.send({ type: "start" });
    await reply.send({ type: "text-start", id: "t" });
    for (const delta of ["One", ", two", ", three."]) {
      await reply.send({ type: "text-delta", id: "t", delta });
    }
    expect(onMessages).not.toHaveBeenCalled();

    await reply.send({ type: "text-end", id: "t" });
    await reply.send({ type: "finish" });
    await reply.end();

    await waitFor(() => expect(onMessages).toHaveBeenCalledTimes(1));
    const [messages] = onMessages.mock.calls[0]!;
    expect(messages.map((m: { role: string }) => m.role)).toEqual([
      "user",
      "assistant",
    ]);
    // The request carried the conversation's id.
    expect(requests(fetch)[0]!.body).toMatchObject({ id: "c1" });
  });

  it("doesn't report a reply stopped before anything arrived", async () => {
    const reply = streamed();
    fetch.mockResolvedValue(reply.response);
    const onMessages = vi.fn();
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" id="c1" onMessages={onMessages} />);

    await user.type(box(), "Never mind{Enter}");
    await reply.send({ type: "start" });
    await reply.send({ type: "text-start", id: "t" });
    await user.click(await screen.findByRole("button", { name: /stop/i }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /stop/i })).toBeNull(),
    );
    expect(onMessages).not.toHaveBeenCalled();
  });

  it("starts from the conversation's saved messages", () => {
    render(
      <Chat
        assistant="WorkBot"
        id="c2"
        initialMessages={[
          {
            id: "m1",
            role: "user",
            parts: [{ type: "text", text: "Saved question" }],
          },
        ]}
      />,
    );
    expect(screen.getByText("Saved question")).toBeDefined();
  });

  it("opens with the server's copy, which holds the turns taken on another channel, labelled with it", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url === "/api/chat?id=c3"
        ? Response.json({
            messages: [
              {
                id: "m1",
                role: "user",
                parts: [{ type: "text", text: "Saved question" }],
                metadata: { channel: "web" },
              },
              {
                id: "w1",
                role: "user",
                parts: [{ type: "text", text: "Asked on my phone" }],
                metadata: { channel: "whatsapp" },
              },
            ],
          })
        : new Response(null, { status: 404 }),
    );
    render(
      <Chat
        assistant="WorkBot"
        id="c3"
        initialMessages={[
          {
            id: "m1",
            role: "user",
            parts: [{ type: "text", text: "Saved question" }],
          },
        ]}
      />,
    );

    expect(await screen.findByText("Asked on my phone")).toBeDefined();
    expect(screen.getByText("via WhatsApp")).toBeDefined();
  });

  it("keeps the browser's copy when the server's is older: it lacks the browser's newest message", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url === "/api/chat?id=c5"
        ? Response.json({
            messages: [
              {
                id: "m1",
                role: "user",
                parts: [{ type: "text", text: "Saved question" }],
                metadata: { channel: "web" },
              },
            ],
          })
        : new Response(null, { status: 404 }),
    );
    render(
      <Chat
        assistant="WorkBot"
        id="c5"
        initialMessages={[
          {
            id: "m1",
            role: "user",
            parts: [{ type: "text", text: "Saved question" }],
          },
          {
            id: "m2",
            role: "user",
            parts: [{ type: "text", text: "Not saved yet" }],
          },
        ]}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("Not saved yet")).toBeDefined();
  });

  it("keeps the browser's copy when the server has none", async () => {
    render(
      <Chat
        assistant="WorkBot"
        id="c4"
        initialMessages={[
          {
            id: "m1",
            role: "user",
            parts: [{ type: "text", text: "Only here" }],
          },
        ]}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("Only here")).toBeDefined();
  });
});

describe("Chat when no model answers", () => {
  it("shows the route's sentence and a Retry button, keeps the message, and Retry asks again", async () => {
    const failed = streamed();
    const answered = streamed();
    fetch
      .mockResolvedValueOnce(failed.response)
      .mockResolvedValueOnce(answered.response);
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" />);

    await user.type(box(), "How much can I refund?{Enter}");
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await failed.send({ type: "start" });
    await failed.send({
      type: "error",
      errorText:
        "The assistant cannot reach its model right now. Try again in a minute.",
    });
    // The chat stops reading at the error part, as it would a closed stream.

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "The assistant cannot reach its model right now. Try again in a minute.",
    );
    // The person's message is still on the page.
    expect(screen.getByText("How much can I refund?")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(lastText(requests(fetch)[1]!)).toBe("How much can I refund?");
    await answered.send({ type: "start" });
    await answered.send({ type: "text-start", id: "t" });
    await answered.send({ type: "text-delta", id: "t", delta: "Up to $200." });
    await answered.send({ type: "text-end", id: "t" });
    await answered.end();
    expect(await screen.findByText("Up to $200.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows any other error's text nowhere: the generic line, with Retry", async () => {
    const failed = streamed();
    fetch.mockResolvedValueOnce(failed.response);
    const user = userEvent.setup();
    render(<Chat assistant="WorkBot" />);

    await user.type(box(), "Hi{Enter}");
    await failed.send({ type: "start" });
    await failed.send({ type: "error", errorText: "secret provider detail" });
    // The chat stops reading at the error part, as it would a closed stream.

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Something went wrong. Try again.");
    expect(alert.textContent).not.toContain("secret provider detail");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
