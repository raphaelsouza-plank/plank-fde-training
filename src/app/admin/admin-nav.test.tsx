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

    expect(links).toEqual(["/admin", "/requests", "/settings"]);
  });

  it.each([
    ["/admin", "Overview"],
    ["/requests", "Requests"],
    ["/requests/new", "Requests"],
    ["/settings", "Settings"],
  ])("marks the current section on %s", (pathname, label) => {
    navigation.pathname = pathname;

    expect(current(renderToStaticMarkup(<AdminNav />))).toBe(label);
  });

  it("does not mark Overview on other admin pages", () => {
    navigation.pathname = "/admin/settings";

    expect(current(renderToStaticMarkup(<AdminNav />))).toBeUndefined();
  });
});

describe("AdminNavList", () => {
  it("marks nothing without a current section, for the loading state", () => {
    expect(renderToStaticMarkup(<AdminNavList />)).not.toContain(
      "aria-current",
    );
  });
});
