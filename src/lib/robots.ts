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
  let rules = 0;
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
      if (value && value.length <= MAX_PATTERN_LENGTH && rules < MAX_RULES) {
        current.robots.rules.push({ allow: key === "allow", pattern: value });
        rules += 1;
      }
    } else if (key === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0)
        current.robots.crawlDelay = seconds;
    }
  }
  // RFC 9309 matches the product token whole (any case): "W" or "Work" isn't ours.
  const token = agent.split("/")[0]!.toLowerCase();
  const own = groups.filter((group) => group.agents.includes(token));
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

/** Rules longer than this are ignored: no real robots.txt needs them. */
export const MAX_PATTERN_LENGTH = 500;
/** Rules a robots.txt is read for at most; the rest are ignored. */
export const MAX_RULES = 1_000;

/**
 * Whether a robots.txt pattern matches a path and its query: from the start, `*` for any
 * run of characters, a final `$` for the end. A two-pointer glob match that goes back
 * only to the last `*`, so a hostile pattern such as `/*a*a*a*a*b` costs at most
 * pattern × path steps, never the runaway backtracking of a regular expression.
 */
export function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  // Without `$`, a pattern matches any path that starts like it.
  const glob = anchored ? pattern.slice(0, -1) : `${pattern}*`;
  let p = 0;
  let s = 0;
  let star = -1;
  let resume = 0;
  while (s < path.length) {
    if (p < glob.length && glob[p] === "*") {
      star = p++;
      resume = s;
    } else if (p < glob.length && glob[p] === path[s]) {
      p++;
      s++;
    } else if (star !== -1) {
      p = star + 1;
      s = ++resume;
    } else {
      return false;
    }
  }
  while (p < glob.length && glob[p] === "*") p++;
  return p === glob.length;
}

/** Whether `robots` lets the scraper read `url`: the longest matching rule decides. */
export function isAllowed(robots: Robots, url: string): boolean {
  const { pathname, search } = new URL(url);
  const path = `${pathname}${search}`;
  let best: { allow: boolean; length: number } | null = null;
  for (const rule of robots.rules) {
    if (!patternMatches(rule.pattern, path)) continue;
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

/** Answers for robots.txt that mean the site has none. */
const NO_ROBOTS = new Set([404, 410]);

/**
 * A site's rules for the scraper, read once per process from its /robots.txt with the
 * same guards as any page. No robots.txt (a 404 or 410) allows everything. One that
 * can't be read (401, 403, 429, a 5xx, a timeout, a refused address) allows nothing for
 * now, and isn't kept: the next call asks again.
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
        if (status !== undefined && NO_ROBOTS.has(status)) return ALLOW_ALL;
        bySite.delete(origin);
        return DISALLOW_ALL;
      },
    );
    bySite.set(origin, robots);
  }
  return robots;
}
