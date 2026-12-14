import { beforeEach, describe, expect, it } from "vitest";

import {
  ALLOW_ALL,
  clearRobotsCache,
  DISALLOW_ALL,
  isAllowed,
  parseRobots,
  robotsFor,
} from "./robots";

/** Hacker News's robots.txt, as it read when this was written. */
const HACKER_NEWS = `User-Agent: *
Crawl-delay: 30
Disallow: /collapse?
Disallow: /login
Disallow: /vote?
Disallow: /x?`;

describe("parseRobots and isAllowed", () => {
  it("reads the * group with its Crawl-delay, and allows what it doesn't disallow", () => {
    const robots = parseRobots(HACKER_NEWS);
    expect(robots.crawlDelay).toBe(30);
    expect(isAllowed(robots, "https://news.ycombinator.com/")).toBe(true);
    expect(isAllowed(robots, "https://news.ycombinator.com/?p=2")).toBe(true);
    expect(isAllowed(robots, "https://news.ycombinator.com/news?p=2")).toBe(
      true,
    );
    expect(isAllowed(robots, "https://news.ycombinator.com/vote?id=1")).toBe(
      false,
    );
    expect(isAllowed(robots, "https://news.ycombinator.com/login")).toBe(false);
  });

  it("uses the group that names the scraper over the * group", () => {
    const robots = parseRobots(`# Everyone may read
User-agent: *
Disallow:

User-agent: SomeBot
User-agent: workbot-scraper
Disallow: /prices # not for scrapers
`);
    expect(isAllowed(robots, "https://shop.example/prices/2026")).toBe(false);
    expect(isAllowed(robots, "https://shop.example/about")).toBe(true);
    expect(
      isAllowed(
        parseRobots("User-agent: *\nDisallow:\n"),
        "https://a.example/x",
      ),
    ).toBe(true);
  });

  it("lets the longest rule win, Allow on a tie, with * and $ patterns", () => {
    const robots = parseRobots(`User-agent: *
Disallow: /suppliers/
Allow: /suppliers/public/
Disallow: /*.pdf$
Allow: /same
Disallow: /same
`);
    const allowed = (path: string) =>
      isAllowed(robots, `https://shop.example${path}`);
    expect(allowed("/suppliers/acme")).toBe(false);
    expect(allowed("/suppliers/public/acme")).toBe(true);
    expect(allowed("/files/list.pdf")).toBe(false);
    expect(allowed("/files/list.pdf?download=1")).toBe(true);
    expect(allowed("/same")).toBe(true);
  });

  it("disallows everything for Disallow: /, and nothing for an empty file", () => {
    expect(isAllowed(DISALLOW_ALL, "https://a.example/")).toBe(false);
    expect(isAllowed(parseRobots(""), "https://a.example/any")).toBe(true);
    expect(parseRobots("")).toEqual(ALLOW_ALL);
  });
});

const publicLookup = async () => ["93.184.216.34"];

function fakeFetch(respond: () => Response) {
  const requested: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    requested.push(String(input));
    return respond();
  }) as typeof globalThis.fetch;
  return { fetch, requested };
}

describe("robotsFor", () => {
  beforeEach(() => clearRobotsCache());

  it("reads a site's robots.txt once, whatever page of the site asks", async () => {
    const { fetch, requested } = fakeFetch(
      () =>
        new Response(HACKER_NEWS, {
          headers: { "content-type": "text/plain" },
        }),
    );
    const options = { fetch, lookup: publicLookup };
    const first = await robotsFor("https://news.ycombinator.com/", options);
    const second = await robotsFor(
      "https://news.ycombinator.com/?p=2",
      options,
    );
    expect(second).toBe(first);
    expect(first.crawlDelay).toBe(30);
    expect(requested).toEqual(["https://news.ycombinator.com/robots.txt"]);
  });

  it("allows everything when a site has no robots.txt", async () => {
    const { fetch } = fakeFetch(
      () => new Response("Not found", { status: 404 }),
    );
    await expect(
      robotsFor("https://a.example/page", { fetch, lookup: publicLookup }),
    ).resolves.toEqual(ALLOW_ALL);
  });

  it("allows nothing when the robots.txt can't be read", async () => {
    const { fetch } = fakeFetch(() => new Response("Down", { status: 503 }));
    await expect(
      robotsFor("https://b.example/page", { fetch, lookup: publicLookup }),
    ).resolves.toEqual(DISALLOW_ALL);
  });
});
