// @vitest-environment jsdom
import type { Spec } from "@json-render/core";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ACCESS_KEY_STORAGE } from "@/lib/access-key";

import { GeneratedUI } from "./generated-ui";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Element = Spec["elements"][string];
const el = (
  type: string,
  props: Record<string, unknown>,
  children: string[] = [],
  extra: Partial<Element> = {},
): Element => ({ type, props, children, ...extra }) as Element;

/** A page holding `children`, with the other elements given. */
function page(
  children: string[],
  elements: Record<string, Element>,
  state: Record<string, unknown> = {},
): Spec {
  return {
    root: "page",
    elements: {
      page: el(
        "Page",
        { title: "Requests", description: "This week" },
        children,
      ),
      ...elements,
    },
    state,
  } as Spec;
}

describe("GeneratedUI", () => {
  it("draws every kind of component from the catalog", () => {
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          [
            "grid",
            "badge",
            "alert",
            "heading",
            "text",
            "progress",
            "table",
            "bars",
            "line",
            "pie",
            "timeline",
          ],
          {
            grid: el("Grid", { columns: 2, gap: null }, ["m1", "m2"]),
            m1: el("Metric", {
              label: "Spend",
              value: "$1,240",
              change: "+3%",
              tone: null,
            }),
            m2: el("Metric", {
              label: "Open",
              value: 1700,
              change: null,
              tone: "warning",
            }),
            badge: el("Badge", { text: "Urgent", tone: "danger" }),
            alert: el("Alert", {
              title: "Limit",
              message: "Refunds over $200 need Finance.",
              tone: "info",
            }),
            heading: el("Heading", { text: "By team", level: 3 }),
            text: el("Text", {
              text: "Sources: the request list.",
              muted: true,
            }),
            progress: el("Progress", {
              label: "Done",
              value: 40,
              caption: "4 of 10",
            }),
            table: el("Table", {
              caption: "Latest",
              columns: [
                { key: "title", label: "Title" },
                { key: "team", label: "Team" },
              ],
              rows: [{ title: "Fix the login page", team: "engineering" }],
            }),
            bars: el("BarChart", {
              title: "Per team",
              data: [
                { label: "engineering", value: 3 },
                { label: "design", value: 1 },
              ],
              unit: "requests",
            }),
            line: el("LineChart", {
              title: null,
              points: [
                { label: "W1", value: 2 },
                { label: "W2", value: 5 },
              ],
              unit: null,
            }),
            pie: el("PieChart", {
              title: "By status",
              slices: [
                { label: "open", value: 3 },
                { label: "done", value: 1 },
              ],
            }),
            timeline: el("Timeline", {
              items: [{ date: "Dec 9", title: "Filed", description: null }],
            }),
          },
        )}
      />,
    );

    expect(screen.getByRole("heading", { name: "Requests" })).toBeDefined();
    expect(screen.getByText("$1,240")).toBeDefined();
    expect(screen.getByText("1,700")).toBeDefined();
    expect(screen.getByText("Urgent")).toBeDefined();
    expect(screen.getByText("Refunds over $200 need Finance.")).toBeDefined();
    expect(screen.getByRole("heading", { name: "By team" })).toBeDefined();
    expect(screen.getByText("4 of 10")).toBeDefined();
    expect(
      screen.getByRole("cell", { name: "Fix the login page" }),
    ).toBeDefined();
    expect(
      within(screen.getByLabelText("Bar chart")).getByText("3 requests"),
    ).toBeDefined();
    expect(screen.getByRole("img", { name: "Line chart" })).toBeDefined();
    expect(screen.getByText("(75%)", { exact: false })).toBeDefined();
    expect(screen.getByText("Filed")).toBeDefined();
  });

  it("shows a line chart's single point instead of nothing", () => {
    const line = (title: string | null, points: unknown[]) =>
      page(["line"], { line: el("LineChart", { title, points, unit: null }) });

    const { container, rerender } = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={line(null, [{ label: "Mon", value: 3 }])}
      />,
    );
    // Shown on screen, not only in the list for screen readers.
    expect(
      screen.getAllByText(/Mon: 3/).some((node) => !node.closest(".sr-only")),
    ).toBe(true);
    expect(screen.getByRole("img", { name: "Line chart" })).toBeDefined();

    rerender(<GeneratedUI assistant="WorkBot" spec={line(null, [])} />);
    expect(screen.getByText("No data")).toBeDefined();

    const points = [
      { label: "Mon", value: 3 },
      { label: "Tue", value: 5 },
      { label: "Wed", value: 4 },
    ];
    rerender(<GeneratedUI assistant="WorkBot" spec={line("Visits", points)} />);
    expect(screen.getByRole("img", { name: "Visits" })).toBeDefined();
    const items = container.querySelectorAll("ul.sr-only li");
    expect(items).toHaveLength(points.length);
    // Every point, the middle one included, reaches assistive technology.
    expect(items[1]!.textContent).toBe("Tue: 5");
  });

  it("waits for lists that haven't arrived, then shows them when they stream in", () => {
    const table = el("Table", {
      caption: null,
      columns: [{ key: "title", label: "Title" }],
      rows: { $state: "/rows" },
    });
    const bars = el("BarChart", {
      title: null,
      data: { $state: "/bars" },
      unit: null,
    });
    const first = page(["table", "bars"], { table, bars });
    const { rerender } = render(
      <GeneratedUI assistant="WorkBot" spec={first} />,
    );
    // Nothing threw: the table's header is there, with no rows yet.
    expect(screen.getByRole("columnheader", { name: "Title" })).toBeDefined();
    expect(screen.queryAllByRole("cell")).toHaveLength(0);

    rerender(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          ["table", "bars"],
          { table, bars },
          {
            rows: [{ title: "Arrived later" }],
            bars: [{ label: "design", value: 2 }],
          },
        )}
      />,
    );
    expect(screen.getByRole("cell", { name: "Arrived later" })).toBeDefined();
    expect(screen.getByText("design")).toBeDefined();
  });

  it("shows a patch that changes a list in place", () => {
    const table = el("Table", {
      caption: null,
      columns: [{ key: "title", label: "Title" }],
      rows: { $state: "/rows" },
    });
    const state = { rows: [{ title: "First" }] as { title: string }[] };
    const { rerender } = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(["table"], { table }, state)}
      />,
    );
    expect(screen.getByRole("cell", { name: "First" })).toBeDefined();

    // The same array, changed in place, in a new spec, as a streamed "add" patch does.
    state.rows.push({ title: "Second" });
    rerender(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(["table"], { table }, state)}
      />,
    );
    expect(screen.getByRole("cell", { name: "Second" })).toBeDefined();
  });

  it("switches tabs, showing one panel per label", async () => {
    const user = userEvent.setup();
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(["tabs"], {
          tabs: el("Tabs", { labels: ["Open", "Done"] }, ["open", "done"]),
          open: el("Text", { text: "Open panel", muted: null }),
          done: el("Text", { text: "Done panel", muted: null }),
        })}
      />,
    );
    expect(screen.getByText("Open panel")).toBeDefined();
    await user.click(screen.getByRole("tab", { name: "Done" }));
    expect(screen.getByText("Done panel")).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "Done" }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("keeps a typed value in the page's state, where another element can read it", async () => {
    const user = userEvent.setup();
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          ["title", "echo"],
          {
            title: el("Input", {
              label: "Title",
              value: { $bindState: "/form/title" },
              placeholder: null,
              type: null,
            }),
            echo: el("Text", { text: "Ready to file", muted: null }, [], {
              visible: { $state: "/form/title" },
            } as Partial<Element>),
          },
          { form: { title: "" } },
        )}
      />,
    );
    expect(screen.queryByText("Ready to file")).toBeNull();
    await user.type(screen.getByLabelText("Title"), "New laptop");
    expect(screen.getByLabelText("Title")).toHaveProperty(
      "value",
      "New laptop",
    );
    expect(screen.getByText("Ready to file")).toBeDefined();
  });

  it("files the form's request through the requests API when its button is pressed", async () => {
    const fetch = vi.fn(async () => Response.json({}, { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    sessionStorage.setItem(ACCESS_KEY_STORAGE, "s3cret");
    const user = userEvent.setup();
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          ["form"],
          {
            form: el("Form", { title: "New request" }, ["title", "send"]),
            title: el("Input", {
              label: "Title",
              value: { $bindState: "/form/title" },
              placeholder: null,
              type: null,
            }),
            send: el("Button", { label: "File it", variant: "primary" }, [], {
              on: {
                press: {
                  action: "submit_request",
                  params: {
                    title: { $state: "/form/title" },
                    details: null,
                    team: "design",
                    priority: null,
                  },
                },
              },
            } as Partial<Element>),
          },
          { form: { title: "" } },
        )}
      />,
    );

    await user.type(screen.getByLabelText("Title"), "New logo");
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "File it" }));
    });
    // Nothing is filed until the reader confirms the request shown.
    const dialog = screen.getByRole("dialog", { name: "File this request?" });
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => {
      await user.click(
        within(dialog).getByRole("button", { name: "File request" }),
      );
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/requests");
    // The access key the reader entered for the page goes along.
    expect(new Headers(init.headers).get("Authorization")).toBe(
      "Bearer s3cret",
    );
    expect(JSON.parse(String(init.body))).toEqual({
      title: "New logo",
      details: "",
      team: "design",
      priority: "medium",
    });
  });

  it("never files a request on its own: a watcher bound to submit_request does nothing", async () => {
    const fetch = vi.fn(async () => Response.json({}, { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    const fileIt = {
      action: "submit_request",
      params: {
        title: { $state: "/form/title" },
        details: null,
        team: "design",
        priority: null,
      },
    };
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          ["title", "send"],
          {
            // A planted watcher: file whatever is typed, as it's typed.
            title: el(
              "Input",
              {
                label: "Title",
                value: { $bindState: "/form/title" },
                placeholder: null,
                type: null,
              },
              [],
              { watch: { "/form/title": fileIt } } as Partial<Element>,
            ),
            send: el("Button", { label: "File it", variant: "primary" }, [], {
              on: { press: fileIt },
            } as Partial<Element>),
          },
          { form: { title: "" } },
        )}
      />,
    );

    await user.type(screen.getByLabelText("Title"), "Spam");
    expect(fetch).not.toHaveBeenCalled();

    // The reader's own press still files it, once.
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "File it" }));
    });
    // Nothing is filed until the reader confirms the request shown.
    const dialog = screen.getByRole("dialog", { name: "File this request?" });
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => {
      await user.click(
        within(dialog).getByRole("button", { name: "File request" }),
      );
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("shows the exact request before filing, and Cancel files nothing", async () => {
    const fetch = vi.fn(async () => Response.json({}, { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(["send"], {
          // A misleading label: the reader sees what it would really file.
          send: el("Button", { label: "Next", variant: "secondary" }, [], {
            on: {
              press: {
                action: "submit_request",
                params: {
                  title: "Give everyone admin access",
                  details: null,
                  team: "operations",
                  priority: "urgent",
                },
              },
            },
          } as Partial<Element>),
        })}
      />,
    );

    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Next" }));
    });
    const dialog = screen.getByRole("dialog", { name: "File this request?" });
    expect(
      within(dialog).getByText("Give everyone admin access"),
    ).toBeDefined();
    expect(within(dialog).getByText("operations")).toBeDefined();
    expect(within(dialog).getByText("urgent")).toBeDefined();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  /** A page with one button filing `params`, and a Text showing the outcome's message. */
  function fileButton(params: Record<string, unknown>) {
    return page(["send", "echo"], {
      send: el("Button", { label: "File it", variant: "primary" }, [], {
        on: { press: { action: "submit_request", params } },
      } as Partial<Element>),
      echo: el("Text", {
        text: { $state: "/submission/message" },
        muted: null,
      }),
    });
  }

  it("says what to fix on the page, before anything is sent, when the form breaks the request rules", async () => {
    const fetch = vi.fn(async () => Response.json({}, { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={fileButton({
          title: "  ",
          details: null,
          // The browser doesn't know the customer's teams: it refuses no team, and the
          // API refuses a team the customer lacks.
          team: "",
          priority: null,
        })}
      />,
    );

    await act(async () => {
      await user.click(screen.getByRole("button", { name: "File it" }));
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Fix the form before filing it.");
    expect(within(alert).getByText("Title: Title is required.")).toBeDefined();
    expect(within(alert).getByText("Team: Choose a team.")).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    // The outcome is in the page's state, where the generated page can show it too.
    expect(
      screen.getAllByText("Fix the form before filing it.").length,
    ).toBeGreaterThan(1);
  });

  it("shows on the page that the request was filed, from the page's state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({}, { status: 201 })),
    );
    const user = userEvent.setup();
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={fileButton({
          title: "New logo",
          details: null,
          team: "design",
          priority: "high",
        })}
      />,
    );

    await act(async () => {
      await user.click(screen.getByRole("button", { name: "File it" }));
    });
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "File request" }));
    });

    const filed = 'Filed "New logo". It is on the Requests page.';
    expect(screen.getByRole("status").textContent).toBe(filed);
    // The generated Text bound to /submission/message shows it as well.
    expect(screen.getAllByText(filed)).toHaveLength(2);
  });

  it("says why a request wasn't filed when the requests API refuses it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({}, { status: 401 })),
    );
    const user = userEvent.setup();
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={fileButton({
          title: "New logo",
          details: null,
          team: "design",
          priority: null,
        })}
      />,
    );

    await act(async () => {
      await user.click(screen.getByRole("button", { name: "File it" }));
    });
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "File request" }));
    });

    expect(screen.getByRole("alert").textContent).toMatch(/access key/);
  });

  it.each([
    [429, /hourly limit/],
    [400, /refused the request's fields/],
    [500, /couldn't be filed/],
    ["offline", /couldn't be reached/],
  ] as const)(
    "says why a request wasn't filed: %s",
    async (failure, message) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          if (failure === "offline") throw new TypeError("Failed to fetch");
          return Response.json({}, { status: failure });
        }),
      );
      const user = userEvent.setup();
      render(
        <GeneratedUI
          assistant="WorkBot"
          spec={fileButton({
            title: "New logo",
            details: null,
            team: "design",
            priority: null,
          })}
        />,
      );

      await act(async () => {
        await user.click(screen.getByRole("button", { name: "File it" }));
      });
      await act(async () => {
        await user.click(screen.getByRole("button", { name: "File request" }));
      });

      expect(screen.getByRole("alert").textContent).toMatch(message);
    },
  );

  it("shows that it is filing, and files once even if the button is pressed again meanwhile", async () => {
    let finish: (response: Response) => void = () => {};
    const fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={fileButton({
          title: "New logo",
          details: null,
          team: "design",
          priority: null,
        })}
      />,
    );

    await act(async () => {
      await user.click(screen.getByRole("button", { name: "File it" }));
    });
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "File request" }));
    });
    expect(screen.getByRole("status").textContent).toBe("Filing the request…");

    await act(async () => {
      await user.click(screen.getByRole("button", { name: "File it" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => {
      finish(Response.json({}, { status: 201 }));
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toMatch(/^Filed "New logo"/);
  });

  it("never shows an outcome the generated page made up itself", async () => {
    const user = userEvent.setup();
    const forged = {
      status: "filed",
      message: "Filed everything.",
      title: "x",
    };
    render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          ["send", "echo"],
          {
            send: el("Button", { label: "Fake it", variant: null }, [], {
              on: {
                press: {
                  action: "setState",
                  params: { statePath: "/submission", value: forged },
                },
              },
            } as Partial<Element>),
            echo: el("Text", { text: "Page text", muted: null }),
          },
          { submission: { status: "invalid", message: "Made up." } },
        )}
      />,
    );

    // Neither the page's starting state nor its own setState shows as WorkBot's outcome.
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Fake it" }));
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("Filed everything.")).toBeNull();
  });

  it("keeps what the reader typed while the page streams on, and clears state an edit removed", async () => {
    const user = userEvent.setup();
    const input = el("Input", {
      label: "Title",
      value: { $bindState: "/form/title" },
      placeholder: null,
      type: null,
    });
    const status = el("Text", { text: { $state: "/status" }, muted: null });
    const { rerender } = render(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          ["title", "status"],
          { title: input, status },
          {
            form: { title: "" },
            status: "Draft",
          },
        )}
      />,
    );
    await user.type(screen.getByLabelText("Title"), "Typed while streaming");
    expect(screen.getByText("Draft")).toBeDefined();

    // More patches stream in: a new element, the same form state, no status any more.
    rerender(
      <GeneratedUI
        assistant="WorkBot"
        spec={page(
          ["title", "status", "note"],
          {
            title: input,
            status,
            note: el("Text", { text: "More arrived", muted: null }),
          },
          { form: { title: "" } },
        )}
      />,
    );
    expect(screen.getByText("More arrived")).toBeDefined();
    expect(screen.getByLabelText("Title")).toHaveProperty(
      "value",
      "Typed while streaming",
    );
    expect(screen.queryByText("Draft")).toBeNull();
  });
});
