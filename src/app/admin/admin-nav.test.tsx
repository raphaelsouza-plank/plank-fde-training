import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AdminNav, AdminNavList } from "./admin-nav";

const navigation = vi.hoisted(() => ({ pathname: "/admin" }));

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}));

beforeEach(() => {
  navigation.pathname = "/admin";
});

/** The text of the link marked as the current page, if any. */
function current(html: string) {
  return html.match(
    /<a[^>]*aria-current="page"[^>]*>.*?<\/svg>([^<]+)<\/a>/,
  )?.[1];
}

describe("AdminNav", () => {
  it("is a navigation landmark named Admin", () => {
    expect(renderToStaticMarkup(<AdminNav />)).toContain(
      '<nav aria-label="Admin">',
    );
  });

  it("links to every admin section, in order", () => {
    const html = renderToStaticMarkup(<AdminNav />);
    const links = [...html.matchAll(/<a[^>]*href="([^"]+)"/g)].map((m) => m[1]);

    expect(links).toEqual([
      "/admin",
      "/requests",
      "/admin/inbox",
      "/admin/sheets",
      "/admin/tickets",
      "/admin/channels",
      "/admin/assistant",
      "/admin/prompts",
      "/admin/traces",
      "/admin/evals",
      // The generated entities' pages, in their descriptions' order.
      "/admin/locations",
      "/admin/vendors",
      "/admin/users",
      "/admin/settings",
    ]);
  });

  it.each([
    ["/admin", "Overview"],
    ["/requests", "Requests"],
    ["/requests/new", "Requests"],
    ["/admin/users", "Users"],
    ["/admin/settings", "Settings"],
    ["/admin/assistant", "Assistant"],
    ["/admin/inbox", "Inbox"],
    ["/admin/inbox/x", "Inbox"],
    ["/admin/sheets", "Sheets"],
    ["/admin/tickets", "Tickets"],
    ["/admin/channels", "Channels"],
    ["/admin/prompts", "Prompts"],
    ["/admin/traces", "Traces"],
  ])("marks the current section on %s", (pathname, label) => {
    navigation.pathname = pathname;

    expect(current(renderToStaticMarkup(<AdminNav />))).toBe(label);
  });

  it("marks Settings, not Overview, on /admin/settings", () => {
    navigation.pathname = "/admin/settings";
    const html = renderToStaticMarkup(<AdminNav />);

    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(current(html)).toBe("Settings");
  });

  it("marks nothing on a path that only starts like a section", () => {
    navigation.pathname = "/admin/inboxes";

    expect(renderToStaticMarkup(<AdminNav />)).not.toContain("aria-current");
  });
});

describe("AdminNavList", () => {
  it("marks nothing without a current section, for the loading state", () => {
    expect(renderToStaticMarkup(<AdminNavList />)).not.toContain(
      "aria-current",
    );
  });
});
