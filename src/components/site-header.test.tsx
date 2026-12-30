import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SiteHeader } from "./site-header";

const navigation = vi.hoisted(() => ({ pathname: null as string | null }));

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}));
// The user's corner reads the session; header-user.test.tsx covers it.
vi.mock("./header-user", () => ({ HeaderUser: () => null }));

beforeEach(() => {
  navigation.pathname = null;
});

const ALL_LINKS =
  /<nav aria-label="Main"[^>]*>.*href="\/requests"[^>]*>Requests<\/a>.*href="\/chat"[^>]*>Chat<\/a>.*href="\/dashboards"[^>]*>Dashboards<\/a>.*href="\/policies"[^>]*>Policies<\/a>.*href="\/admin\/settings".*<\/nav>/;

describe("SiteHeader", () => {
  it("links the WorkBot mark home", () => {
    expect(renderToStaticMarkup(<SiteHeader />)).toMatch(
      /<a[^>]*href="\/"[^>]*>.*WorkBot<\/a>/,
    );
  });

  it("links to requests, chat, dashboards, policies, then settings, from the main navigation", () => {
    expect(renderToStaticMarkup(<SiteHeader />)).toMatch(ALL_LINKS);
  });

  it("marks Requests as the current page on /requests/new", () => {
    navigation.pathname = "/requests/new";
    const html = renderToStaticMarkup(<SiteHeader />);
    expect(html).toMatch(/aria-current="page"[^>]*>Requests</);
    expect(html.match(/aria-current/g)).toHaveLength(1);

    navigation.pathname = null;
    const unknown = renderToStaticMarkup(<SiteHeader />);
    expect(unknown).toMatch(ALL_LINKS);
    expect(unknown).not.toContain("aria-current");
  });

  it("marks no link on the home page", () => {
    navigation.pathname = "/";
    expect(renderToStaticMarkup(<SiteHeader />)).not.toContain("aria-current");
  });

  it("does not mark a link whose href only prefixes the path", () => {
    navigation.pathname = "/chatter";
    expect(renderToStaticMarkup(<SiteHeader />)).not.toContain("aria-current");
  });
});
