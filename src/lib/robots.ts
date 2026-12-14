// Relative `.ts` imports, not `@/`, so plain Node can load this module for `pnpm scrape`.
import { fetchPage, ReadPageError, type FetchPageOptions } from "./web.ts";

/**
 * robots.txt, read the way RFC 9309 says: the group for our user agent if the file has
 * one, otherwise the `*` group; the longest matching Allow or Disallow rule wins, Allow on
 * a tie; `*` matches anything and `$` ends a pattern. `Crawl-delay`, which the RFC leaves
 * out but many sites (Hacker News among them) set, is kept so the scraper can honour it.
 */

/** The product token the scraper sends, and looks for in robots.txt groups. */
export const SCRAPER_AGENT = "WorkBot-Scraper";

/** One site's rules for the scraper. */
export type Robots = {
  rules: { allow: boolean; pattern: string }[];
  /** Seconds the site asks crawlers to wait between requests, if it says. */
  crawlDelay: number | null;
};

/** Rules that allow everything: a site without a robots.txt. */
export const ALLOW_ALL: Robots = { rules: [], crawlDelay: null };
/** Rules that allow nothing: a robots.txt that couldn't be read (RFC 9309, 2.3.1.4). */
export const DISALLOW_ALL: Robots = {
  rules: [{ allow: false, pattern: "/" }],
  crawlDelay: null,
};

type Group = { agents: string[]; robots: Robots };

/** The rules in a robots.txt that apply to `agent`. */
export function parseRobots(text: string, agent = SCRAPER_AGENT): Robots {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const match = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (key === "user-agent") {
      // Consecutive User-agent lines share one group.
      if (!current || !lastWasAgent) {
        current = { agents: [], robots: { rules: [], crawlDelay: null } };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      // An empty Disallow allows everything: no rule at all.
      if (value)
        current.robots.rules.push({ allow: key === "allow", pattern: value });
    } else if (key === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0)
        current.robots.crawlDelay = seconds;
    }
  }
  const token = agent.toLowerCase();
  const own = groups.filter((group) =>
    group.agents.some((name) => name !== "*" && token.startsWith(name)),
  );
  const chosen = own.length
    ? own
    : groups.filter((group) => group.agents.includes("*"));
  return {
    rules: chosen.flatMap((group) => group.robots.rules),
    crawlDelay:
      chosen
        .map((group) => group.robots.crawlDelay)
        .find((delay) => delay !== null) ?? null,
  };
}

/** A robots.txt pattern as a regular expression over a path and its query. */
function patternRegExp(pattern: string): RegExp {
  const ends = pattern.endsWith("$");
  const body = (ends ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${ends ? "$" : ""}`);
}

/** Whether `robots` lets the scraper read `url`: the longest matching rule decides. */
export function isAllowed(robots: Robots, url: string): boolean {
  const { pathname, search } = new URL(url);
  const path = `${pathname}${search}`;
  let best: { allow: boolean; length: number } | null = null;
  for (const rule of robots.rules) {
    if (!patternRegExp(rule.pattern).test(path)) continue;
    const length = rule.pattern.length;
    if (
      !best ||
      length > best.length ||
      (length === best.length && rule.allow)
    ) {
      best = { allow: rule.allow, length };
    }
  }
  return best?.allow ?? true;
}

/** Each site's rules, read once per process. */
const bySite = new Map<string, Promise<Robots>>();

/** Forgets every site's rules; for tests. */
export function clearRobotsCache(): void {
  bySite.clear();
}

/**
 * A site's rules for the scraper, read once per process from its /robots.txt with the
 * same guards as any page. No robots.txt (a 4xx) allows everything; one that can't be
 * read (a 5xx, a timeout, a refused address) allows nothing.
 */
export function robotsFor(
  url: string,
  options: FetchPageOptions = {},
): Promise<Robots> {
  const origin = new URL(url).origin;
  let robots = bySite.get(origin);
  if (!robots) {
    robots = fetchPage(`${origin}/robots.txt`, options).then(
      (page) => parseRobots(page.html),
      (error: unknown) => {
        const status =
          error instanceof ReadPageError ? error.status : undefined;
        return status !== undefined && status >= 400 && status < 500
          ? ALLOW_ALL
          : DISALLOW_ALL;
      },
    );
    bySite.set(origin, robots);
  }
  return robots;
}
