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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACCESS_KEY_STORAGE } from "@/lib/access-key";

import { EXAMPLES, Generator, NO_CHANGE, NO_PAGE } from "./generator";

/** A /api/generate reply: the given lines as a text stream, sent in small pieces. */
function reply(lines: string[]) {
  const text = lines.map((line) => `${line}\n`).join("");
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < text.length; i += 40) {
          controller.enqueue(encoder.encode(text.slice(i, i + 40)));
        }
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
}

const patch = (op: object) => JSON.stringify(op);
const DASHBOARD = [
  patch({ op: "add", path: "/root", value: "page" }),
  patch({
    op: "add",
    path: "/elements/page",
    value: {
      type: "Page",
      props: { title: "Operations", description: null },
      children: ["chart"],
    },
  }),
  patch({
    op: "add",
    path: "/elements/chart",
    value: {
      type: "BarChart",
      props: { title: "By team", data: { $state: "/byTeam" }, unit: null },
      children: [],
    },
  }),
  // The state arrives after the chart that reads it.
  patch({
    op: "add",
    path: "/state/byTeam",
    value: [{ label: "engineering", value: 3 }],
  }),
];

let fetch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The JSON body of the n-th request to /api/generate. */
const body = (n: number) =>
  JSON.parse(String((fetch.mock.calls[n]![1] as RequestInit).body)) as {
    prompt: string;
    currentSpec?: { root: string };
  };

describe("Generator", () => {
  it("offers the 3 examples: an operations dashboard, an intake form and a timeline", () => {
    render(<Generator assistant="WorkBot" />);
    const group = screen.getByRole("group", { name: "Examples" });
    for (const example of EXAMPLES) {
      expect(
        within(group).getByRole("button", { name: example.label }),
      ).toBeDefined();
    }
    expect(within(group).getAllByRole("button")).toHaveLength(3);
    expect(EXAMPLES.map((example) => example.label)).toEqual([
      "Operations dashboard",
      "Request intake form",
      "Request timeline",
    ]);
  });

  it("builds the page as it streams in, including state that comes after its element", async () => {
    fetch.mockResolvedValue(reply(DASHBOARD));
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);

    await user.click(
      screen.getByRole("button", { name: "Operations dashboard" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Operations" }),
    ).toBeDefined();
    expect(await screen.findByText("engineering")).toBeDefined();
    expect(body(0)).toEqual({ prompt: EXAMPLES[0].prompt });
    expect(fetch.mock.calls[0]![0]).toBe("/api/generate");
  });

  it("edits the page on screen: the next request sends it along, and only the patch changes", async () => {
    fetch.mockResolvedValueOnce(reply(DASHBOARD)).mockResolvedValueOnce(
      reply([
        patch({
          op: "replace",
          path: "/elements/page/props/title",
          value: "Operations this week",
        }),
      ]),
    );
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(
      screen.getByRole("button", { name: "Operations dashboard" }),
    );
    await screen.findByText("engineering");

    await user.type(
      screen.getByRole("textbox", { name: "What should the page show?" }),
      "Call it this week{Enter}",
    );

    expect(
      await screen.findByRole("heading", { name: "Operations this week" }),
    ).toBeDefined();
    // The rest of the page stayed.
    expect(screen.getByText("engineering")).toBeDefined();
    expect(body(1).prompt).toBe("Call it this week");
    expect(body(1).currentSpec?.root).toBe("page");
  });

  it('says "No page came back" when a reply has no page at all', async () => {
    fetch.mockResolvedValue(reply(["Sorry, I can't build that."]));
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);

    await user.click(screen.getByRole("button", { name: "Request timeline" }));

    expect((await screen.findByRole("alert")).textContent).toBe(NO_PAGE);
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
  });

  it("says so when a reply has a root but no element for it", async () => {
    fetch.mockResolvedValue(
      reply([patch({ op: "add", path: "/root", value: "page" })]),
    );
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(screen.getByRole("button", { name: "Request timeline" }));
    expect((await screen.findByRole("alert")).textContent).toBe(NO_PAGE);
  });

  it("asks for the access key on a 401, then sends the request again with it", async () => {
    fetch
      .mockResolvedValueOnce(
        Response.json({ error: "no", issues: [] }, { status: 401 }),
      )
      .mockResolvedValueOnce(reply(DASHBOARD));
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);

    await user.click(
      screen.getByRole("button", { name: "Operations dashboard" }),
    );
    await user.type(
      await screen.findByLabelText("Dashboards need the chat's access key."),
      "s3cret",
    );
    await user.click(screen.getByRole("button", { name: "Save key" }));

    await screen.findByRole("heading", { name: "Operations" });
    const headers = new Headers(
      (fetch.mock.calls[1]![1] as RequestInit).headers,
    );
    expect(headers.get("Authorization")).toBe("Bearer s3cret");
    expect(sessionStorage.getItem(ACCESS_KEY_STORAGE)).toBe("s3cret");
  });

  it("says why WorkBot refused a request, from its answer", async () => {
    fetch.mockResolvedValue(
      Response.json(
        {
          error: "Invalid request",
          issues: [
            {
              code: "invalid_spec",
              message: "The current page doesn't match WorkBot's components.",
              path: ["currentSpec"],
            },
          ],
        },
        { status: 400 },
      ),
    );
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(screen.getByRole("button", { name: "Request timeline" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "WorkBot couldn't use that: The current page doesn't match WorkBot's components.",
    );
  });

  it("says WorkBot couldn't be reached when the request fails", async () => {
    fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(screen.getByRole("button", { name: "Request timeline" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "WorkBot couldn't be reached. Try again.",
    );
  });

  it("says something went wrong on a 500", async () => {
    fetch.mockResolvedValue(
      Response.json({ error: "x", issues: [] }, { status: 500 }),
    );
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(screen.getByRole("button", { name: "Request timeline" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Something went wrong. Try again.",
    );
  });

  it("says when the hourly limit is reached", async () => {
    fetch.mockResolvedValue(
      Response.json({ error: "x", issues: [] }, { status: 429 }),
    );
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(
      screen.getByRole("button", { name: "Request intake form" }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /hourly limit/,
    );
  });

  it("starts over with a fresh page", async () => {
    fetch.mockResolvedValue(reply(DASHBOARD));
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(
      screen.getByRole("button", { name: "Operations dashboard" }),
    );
    await screen.findByRole("heading", { name: "Operations" });

    await act(async () => {
      await user.click(screen.getByRole("button", { name: /start over/i }));
    });
    expect(screen.queryByRole("heading", { name: "Operations" })).toBeNull();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /build the page/i }),
      ).toBeDefined(),
    );
  });

  it("says nothing went wrong when the reader stops before the reply starts", async () => {
    fetch.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(screen.getByRole("button", { name: "Request timeline" }));
    await user.click(screen.getByRole("button", { name: /stop/i }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /stop/i })).toBeNull(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says no change came back when an edit brings no patches, and keeps the page", async () => {
    fetch
      .mockResolvedValueOnce(reply(DASHBOARD))
      .mockResolvedValueOnce(reply(["I'd rather not."]));
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(
      screen.getByRole("button", { name: "Operations dashboard" }),
    );
    await screen.findByText("engineering");

    await user.type(
      screen.getByRole("textbox", { name: "What should the page show?" }),
      "Do something odd{Enter}",
    );
    expect((await screen.findByRole("alert")).textContent).toBe(NO_CHANGE);
    expect(screen.getByRole("heading", { name: "Operations" })).toBeDefined();
  });

  it("keeps the page on screen until a new one starts streaming", async () => {
    fetch
      .mockResolvedValueOnce(reply(DASHBOARD))
      .mockResolvedValueOnce(
        Response.json({ error: "x", issues: [] }, { status: 429 }),
      );
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(
      screen.getByRole("button", { name: "Operations dashboard" }),
    );
    await screen.findByText("engineering");

    // A new example fails: the page that was there stays.
    await user.click(screen.getByRole("button", { name: "Request timeline" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("heading", { name: "Operations" })).toBeDefined();
  });

  it("retries an edit as an edit after the access key is saved", async () => {
    fetch
      .mockResolvedValueOnce(reply(DASHBOARD))
      .mockResolvedValueOnce(
        Response.json({ error: "no", issues: [] }, { status: 401 }),
      )
      .mockResolvedValueOnce(reply(DASHBOARD));
    const user = userEvent.setup();
    render(<Generator assistant="WorkBot" />);
    await user.click(
      screen.getByRole("button", { name: "Operations dashboard" }),
    );
    await screen.findByText("engineering");

    await user.type(
      screen.getByRole("textbox", { name: "What should the page show?" }),
      "Make it a pie{Enter}",
    );
    await user.type(
      await screen.findByLabelText("Dashboards need the chat's access key."),
      "s3cret",
    );
    await user.click(screen.getByRole("button", { name: "Save key" }));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(body(2).prompt).toBe("Make it a pie");
    expect(body(2).currentSpec?.root).toBe("page");
  });

  it("stops a request still streaming when the reader leaves the page", async () => {
    let signal: AbortSignal | undefined;
    fetch.mockImplementation((_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise(() => {});
    });
    const user = userEvent.setup();
    const { unmount } = render(<Generator assistant="WorkBot" />);
    await user.click(screen.getByRole("button", { name: "Request timeline" }));
    expect(signal?.aborted).toBe(false);

    unmount();
    expect(signal?.aborted).toBe(true);
  });
});
