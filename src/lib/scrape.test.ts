import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { clearRobotsCache } from "./robots";
import {
  clearScrapeCache,
  MAX_CACHED_PAGES,
  MAX_CRAWL_DELAY_MS,
  nextLink,
  recordsSection,
  scrape,
  SCRAPE_DELAY_MS,
  SCRAPER_USER_AGENT,
  SCRAPE_PROMPT,
  SCRAPE_TEXT_LIMIT,
  SupplierSchema,
  type Supplier,
} from "./scrape";
import { ReadPageError } from "./web";

const BASE = "https://suppliers.example/list?page=1";

describe("nextLink", () => {
  it.each([
    [
      '<link rel="next" href="/list?page=2">',
      "https://suppliers.example/list?page=2",
    ],
    [
      '<a href="?page=2" rel="next">2</a>',
      "https://suppliers.example/list?page=2",
    ],
    [
      "<a rel='prev nofollow' href='/a'>1</a><a rel='nofollow next' href='/b'>2</a>",
      "https://suppliers.example/b",
    ],
    [
      '<a href="/list?page=2">Next</a>',
      "https://suppliers.example/list?page=2",
    ],
    [
      '<a href="/list?page=2"><span>Next page</span> ›</a>',
      "https://suppliers.example/list?page=2",
    ],
    [
      '<a href="/list?page=2">more</a>',
      "https://suppliers.example/list?page=2",
    ],
    [
      '<a href="https://cdn.example/older">Older posts</a>',
      "https://cdn.example/older",
    ],
    ['<a href="page/2">›</a>', "https://suppliers.example/page/2"],
    ['<a href="page/2"> &raquo; </a>', "https://suppliers.example/page/2"],
    [
      '<a href="?page=2&amp;sort=name">»</a>',
      "https://suppliers.example/list?page=2&sort=name",
    ],
  ])("finds %s", (html, expected) => {
    expect(nextLink(`<body>${html}</body>`, BASE)).toBe(expected);
  });

  it("prefers rel=next over a link whose text says next", () => {
    expect(
      nextLink(
        '<a href="/wrong">Next</a><link rel="next" href="/right">',
        BASE,
      ),
    ).toBe("https://suppliers.example/right");
  });

  it.each([
    ['<a href="/about">About us</a><a href="/news">Read more about us</a>'],
    ['<a href="#top">Next</a>'],
    ['<a href="mailto:hi@suppliers.example">Next</a>'],
    ['<a href="javascript:void(0)">›</a>'],
    ['<a href="/list?page=1">Next</a>'],
    ["<p>Next</p>"],
  ])("finds no next link in %s", (html) => {
    expect(nextLink(html, BASE)).toBeNull();
  });
});

/** A fake fetch that answers each address from `pages`, and 404 for any other. */
function fakeFetch(pages: Record<string, string>) {
  /** Pages asked for, robots.txt aside. */
  const requested: string[] = [];
  const robots: string[] = [];
  const agents: (string | null)[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    agents.push(new Headers(init?.headers).get("user-agent"));
    if (url.endsWith("/robots.txt")) robots.push(url);
    else requested.push(url);
    const body = pages[url];
    return body === undefined
      ? new Response("Not found", { status: 404 })
      : new Response(body, { headers: { "content-type": "text/html" } });
  }) as typeof globalThis.fetch;
  return { fetch, requested, robots, agents };
}

const publicLookup = async () => ["93.184.216.34"];

/** Records each wait instead of waiting. */
const waits: number[] = [];
const noWait = async (ms: number) => {
  waits.push(ms);
};

beforeEach(() => {
  clearScrapeCache();
  clearRobotsCache();
  waits.length = 0;
});

/**
 * A scripted model that answers by page: it reads the address on the first line of each
 * prompt and returns that page's records, as JSON.
 */
function modelByPage(answers: Record<string, unknown[]>) {
  const pagesAsked: string[] = [];
  const model = new MockLanguageModelV4({
    modelId: "claude-haiku-5-5",
    doGenerate: async ({ prompt }) => {
      const user = prompt.find((message) => message.role === "user")!;
      const text = (user.content as { type: string; text: string }[])
        .map((part) => part.text)
        .join("");
      const address = text.split("\n")[0]!;
      pagesAsked.push(address);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ items: answers[address] ?? [] }),
          },
        ],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: {
            total: 10,
            noCache: 10,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 5, text: 5, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  return { model, pagesAsked };
}

const supplier = (name: string, rest: Partial<Supplier> = {}): Supplier => ({
  name,
  hours: null,
  services: null,
  prices: null,
  contact: null,
  ...rest,
});

const PAGE_1 = "https://suppliers.example/list?page=1";
const PAGE_2 = "https://suppliers.example/list?page=2";
const PAGE_3 = "https://suppliers.example/list?page=3";

const LISTING = {
  [PAGE_1]: `<h1>Suppliers</h1><p>Acme Print, Mon-Fri 8:00am-6:30pm</p><p>Bolt Couriers</p><a href="?page=2">Next ›</a>`,
  [PAGE_2]: `<p>Cargo &amp; Co, call (415) 555-0199</p><link rel="next" href="/list?page=3">`,
  [PAGE_3]: `<p>Nothing else here.</p>`,
};

const ANSWERS = {
  [PAGE_1]: [
    supplier("Acme Print", { hours: "Mon-Fri 8:00am-6:30pm" }),
    supplier("Bolt Couriers"),
  ],
  [PAGE_2]: [supplier("Cargo & Co", { contact: "(415) 555-0199" })],
  [PAGE_3]: [],
};

describe("recordsSection", () => {
  it("takes <main>, not <main-nav>, and the role=main element up to its own closing tag", () => {
    expect(
      recordsSection(
        "<main-nav>Menu</main-nav><main><p>Acme</p><nav>Filters</nav></main><footer>©</footer>",
      ),
    ).toBe("<p>Acme</p> ");
    expect(
      recordsSection(
        '<body><div role="main"><div><p>Acme</p></div><div>Bolt</div></div><div class="footer">© Footer</div></body>',
      ),
    ).toBe("<div><p>Acme</p></div><div>Bolt</div>");
  });

  it("drops scripts, styles and the page's frame, and a script that never closes", () => {
    expect(
      recordsSection(
        "<body><header>Logo</header><style>p{}</style><p>Acme</p><aside>Ads</aside><footer>©</footer><script>never ends",
      ).replace(/\s+/g, " "),
    ).toBe(" <p>Acme</p> ");
  });

  it("stays fast on a page built to slow regular expressions down", () => {
    const hostile = [
      "<script ".repeat(20_000),
      "<nav>".repeat(20_000),
      '<div role="x" '.repeat(20_000),
      "<main".repeat(20_000),
    ];
    for (const html of hostile) {
      const started = performance.now();
      recordsSection(`<body>${html}<p>Acme</p></body>`);
      expect(performance.now() - started).toBeLessThan(1_000);
    }
  });
});

describe("scrape", () => {
  it("reads one page by default and returns its records in the schema's shape", async () => {
    const { fetch, requested } = fakeFetch(LISTING);
    const { model, pagesAsked } = modelByPage(ANSWERS);

    const items = await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
    });

    expect(items).toEqual(ANSWERS[PAGE_1]);
    expect(requested).toEqual([PAGE_1]);
    expect(pagesAsked).toEqual([PAGE_1]);
  });

  it("follows each page's next link, up to pages times, so each page gets its own records", async () => {
    const { fetch, requested } = fakeFetch(LISTING);
    const { model, pagesAsked } = modelByPage(ANSWERS);
    const seen: { url: string; items: number }[] = [];

    const items = await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      pages: 5,
      onPage: (page) => seen.push(page),
    });

    expect(items.map((item) => item.name)).toEqual([
      "Acme Print",
      "Bolt Couriers",
      "Cargo & Co",
    ]);
    expect(items[2]).toEqual(
      supplier("Cargo & Co", { contact: "(415) 555-0199" }),
    );
    // Page 3 has no next link, so 3 of the 5 allowed pages are read.
    expect(requested).toEqual([PAGE_1, PAGE_2, PAGE_3]);
    expect(pagesAsked).toEqual([PAGE_1, PAGE_2, PAGE_3]);
    expect(seen).toMatchObject([
      { url: PAGE_1, items: 2, cut: false },
      { url: PAGE_2, items: 1, cut: false },
      { url: PAGE_3, items: 0, cut: false },
    ]);
  });

  it("stops after pages pages even when there is another next link", async () => {
    const { fetch, requested } = fakeFetch(LISTING);
    const { model } = modelByPage(ANSWERS);
    const items = await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      pages: 2,
    });
    expect(items).toHaveLength(3);
    expect(requested).toEqual([PAGE_1, PAGE_2]);
  });

  it("gives an empty list for a page with no matching records", async () => {
    const { fetch } = fakeFetch(LISTING);
    const { model } = modelByPage(ANSWERS);
    await expect(
      scrape(PAGE_3, SupplierSchema, model, {
        fetch,
        lookup: publicLookup,
        wait: noWait,
      }),
    ).resolves.toEqual([]);
  });

  it("throws fetchPage's error, with its status, for a page that isn't there", async () => {
    const { fetch } = fakeFetch(LISTING);
    const { model, pagesAsked } = modelByPage(ANSWERS);
    const error = await scrape(
      "https://suppliers.example/gone",
      SupplierSchema,
      model,
      { fetch, lookup: publicLookup, wait: noWait },
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ReadPageError);
    expect(error).toMatchObject({
      status: 404,
      message: "The page answered 404.",
    });
    expect(pagesAsked).toEqual([]);
  });

  it("sends the page as text, not HTML, with its address first, cut to 12,000 characters", async () => {
    const long = `<main><p>${"word ".repeat(5_000)}</p></main>`;
    const { fetch } = fakeFetch({
      [PAGE_1]: `<h1>Acme &amp; Sons</h1>${long}`,
    });
    const { model } = modelByPage({});
    await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
    });

    const call = model.doGenerateCalls[0]!;
    expect(call.prompt[0]).toMatchObject({
      role: "system",
      content: SCRAPE_PROMPT,
    });
    const text = JSON.stringify(call.prompt.at(-1));
    const sent = (call.prompt.at(-1)!.content as { text: string }[])[0]!.text;
    // The heading sits outside <main>, so only the records section is sent.
    expect(sent.startsWith(`${PAGE_1}\n\nword word`)).toBe(true);
    expect(sent).not.toContain("Acme");
    expect(text).not.toContain("<h1>");
    expect(sent.length).toBe(PAGE_1.length + 2 + SCRAPE_TEXT_LIMIT);
    expect(SCRAPE_PROMPT).toContain(
      "Copy each value exactly as the page writes it",
    );
    expect(call.responseFormat).toMatchObject({ type: "json" });
  });

  it("reports a page the model saw only part of: its text past limit, or its body past the byte cap", async () => {
    const long = `<p>${"word ".repeat(5_000)}</p>`;
    const seen: { url: string; cut: boolean }[] = [];
    const onPage = (page: { url: string; cut: boolean }) =>
      seen.push({ url: page.url, cut: page.cut });

    const { fetch } = fakeFetch({ [PAGE_1]: long, [PAGE_3]: "<p>Short.</p>" });
    const { model } = modelByPage({});
    await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      onPage,
    });
    await scrape(PAGE_3, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      onPage,
    });
    // Under the text limit, but the body stopped at 100 bytes (read again, not cached).
    clearScrapeCache();
    await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      limit: 100_000,
      maxBytes: 100,
      onPage,
    });

    expect(seen).toEqual([
      { url: PAGE_1, cut: true },
      { url: PAGE_3, cut: false },
      { url: PAGE_1, cut: true },
    ]);
  });

  it("sends the section that holds the records: <main>, or the body without its header, menus and footer", async () => {
    const chrome =
      "<header><nav><a href='/'>Home</a> Suppliers Deals Sign in</nav></header>";
    const footer =
      "<footer>© Suppliers Inc. Terms Privacy <a href='?page=2'>Next</a></footer>";
    const { fetch } = fakeFetch({
      [PAGE_1]: `<html><head><title>Suppliers</title><style>p{}</style></head><body>${chrome}<main><p>Acme Print</p><nav>Filter by city</nav></main>${footer}<script>track()</script></body></html>`,
      [PAGE_2]: `<html><body>${chrome}<aside>Ads</aside><table><tr><td>Bolt Couriers</td></tr></table>${footer}</body></html>`,
    });
    const { model } = modelByPage({});
    const sizes: number[] = [];
    await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      pages: 2,
      onPage: (page) => sizes.push(page.characters),
    });

    const sent = model.doGenerateCalls.map(
      (call) => (call.prompt.at(-1)!.content as { text: string }[])[0]!.text,
    );
    expect(sent).toEqual([
      `${PAGE_1}\n\nAcme Print`,
      `${PAGE_2}\n\nBolt Couriers`,
    ]);
    // The next link sat in the footer: it is still followed.
    expect(sizes).toEqual(["Acme Print".length, "Bolt Couriers".length]);
  });

  it("caches a page's records by address, so a page read again costs no fetch and no model call", async () => {
    const { fetch, requested } = fakeFetch(LISTING);
    const { model, pagesAsked } = modelByPage(ANSWERS);
    const seen: { url: string; cached: boolean }[] = [];
    const options = {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      pages: 2,
      onPage: (page: { url: string; cached: boolean }) =>
        seen.push({ url: page.url, cached: page.cached }),
    };

    const first = await scrape(PAGE_1, SupplierSchema, model, options);
    const again = await scrape(PAGE_1, SupplierSchema, model, options);

    expect(again).toEqual(first);
    expect(requested).toEqual([PAGE_1, PAGE_2]);
    expect(pagesAsked).toEqual([PAGE_1, PAGE_2]);
    expect(seen).toEqual([
      { url: PAGE_1, cached: false },
      { url: PAGE_2, cached: false },
      { url: PAGE_1, cached: true },
      { url: PAGE_2, cached: true },
    ]);
    // Another schema is another question: the same page is read for it.
    await scrape(PAGE_1, z.object({ name: z.string() }), model, {
      ...options,
      pages: 1,
    });
    expect(pagesAsked).toEqual([PAGE_1, PAGE_2, PAGE_1]);
  });

  it("names itself, reads robots.txt once per site, and waits at least 1 second between pages", async () => {
    const { fetch, robots, agents } = fakeFetch(LISTING);
    const { model } = modelByPage(ANSWERS);
    await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      pages: 3,
    });

    expect(robots).toEqual(["https://suppliers.example/robots.txt"]);
    expect(new Set(agents)).toEqual(new Set([SCRAPER_USER_AGENT]));
    expect(SCRAPER_USER_AGENT).toBe("WorkBot-Scraper/1.0");
    // 3 pages, 2 waits: none before the first.
    expect(waits).toEqual([SCRAPE_DELAY_MS, SCRAPE_DELAY_MS]);
    expect(SCRAPE_DELAY_MS).toBe(1_000);
  });

  it("waits as long as the site's Crawl-delay asks, up to a minute", async () => {
    const { fetch } = fakeFetch({
      ...LISTING,
      "https://suppliers.example/robots.txt":
        "User-agent: *\nCrawl-delay: 30\n",
    });
    const { model } = modelByPage(ANSWERS);
    await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      pages: 2,
    });
    expect(waits).toEqual([30_000]);

    clearScrapeCache();
    clearRobotsCache();
    waits.length = 0;
    const { fetch: slow } = fakeFetch({
      ...LISTING,
      "https://suppliers.example/robots.txt":
        "User-agent: *\nCrawl-delay: 600\n",
    });
    await scrape(PAGE_1, SupplierSchema, model, {
      fetch: slow,
      lookup: publicLookup,
      wait: noWait,
      pages: 2,
    });
    expect(waits).toEqual([MAX_CRAWL_DELAY_MS]);
  });

  it("refuses a page robots.txt disallows, with a clear error, before fetching it", async () => {
    const { fetch, requested } = fakeFetch({
      ...LISTING,
      "https://suppliers.example/robots.txt":
        "User-agent: *\nDisallow: /list?page=2\n",
    });
    const { model, pagesAsked } = modelByPage(ANSWERS);
    const error = await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      pages: 2,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ReadPageError);
    expect((error as Error).message).toBe(
      `${PAGE_2} is disallowed by the site's robots.txt, so it isn't read.`,
    );
    expect(requested).toEqual([PAGE_1]);
    expect(pagesAsked).toEqual([PAGE_1]);
  });

  it("checks robots.txt again for the address a redirect leads to", async () => {
    const pages: Record<string, () => Response> = {
      "https://suppliers.example/robots.txt": () =>
        new Response("User-agent: *\nDisallow: /private\n"),
      [PAGE_1]: () =>
        new Response(null, {
          status: 302,
          headers: { location: "/private/list" },
        }),
    };
    const requested: string[] = [];
    const fetch = (async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return (
        pages[String(input)]?.() ??
        new Response("<p>Secret</p>", {
          headers: { "content-type": "text/html" },
        })
      );
    }) as typeof globalThis.fetch;
    const { model, pagesAsked } = modelByPage({});

    const error = await scrape(PAGE_1, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ReadPageError);
    expect((error as Error).message).toBe(
      `${PAGE_1} redirected to https://suppliers.example/private/list, which the site's robots.txt disallows, so it isn't read.`,
    );
    expect(pagesAsked).toEqual([]);
  });

  it("stops when a next link redirects to a page already read", async () => {
    const ROOT = "https://suppliers.example/";
    const pages: Record<string, () => Response> = {
      [ROOT]: () =>
        new Response(
          `<p>Acme Print</p><p>Bolt Couriers</p><a href="/?page=2">Next ›</a>`,
          { headers: { "content-type": "text/html" } },
        ),
      [`${ROOT}?page=2`]: () =>
        new Response(null, { status: 302, headers: { location: "/" } }),
    };
    const fetch = (async (input: RequestInfo | URL) =>
      pages[String(input)]?.() ??
      new Response("Not found", { status: 404 })) as typeof globalThis.fetch;
    const { model } = modelByPage({
      [ROOT]: [supplier("Acme Print"), supplier("Bolt Couriers")],
    });

    const items = await scrape(ROOT, SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
      pages: 3,
    });

    expect(items).toHaveLength(2);
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("keeps at most 500 pages in the cache, dropping the oldest", async () => {
    const fetch = (async () =>
      new Response("<p>One supplier</p>", {
        headers: { "content-type": "text/html" },
      })) as typeof globalThis.fetch;
    const { model, pagesAsked } = modelByPage({});
    const page = (n: number) => `https://suppliers.example/s/${n}`;
    for (let n = 0; n <= MAX_CACHED_PAGES; n += 1) {
      await scrape(page(n), SupplierSchema, model, {
        fetch,
        lookup: publicLookup,
        wait: noWait,
      });
    }
    expect(MAX_CACHED_PAGES).toBe(500);
    // The newest is still cached; the oldest was dropped and is read again.
    await scrape(page(MAX_CACHED_PAGES), SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
    });
    expect(pagesAsked).toHaveLength(MAX_CACHED_PAGES + 1);
    await scrape(page(0), SupplierSchema, model, {
      fetch,
      lookup: publicLookup,
      wait: noWait,
    });
    expect(pagesAsked).toHaveLength(MAX_CACHED_PAGES + 2);
  });

  it("rejects records that don't fit the schema", async () => {
    const { fetch } = fakeFetch(LISTING);
    const { model } = modelByPage({ [PAGE_1]: [{ name: 42 }] });
    await expect(
      scrape(PAGE_1, z.object({ name: z.string() }), model, {
        fetch,
        lookup: publicLookup,
        wait: noWait,
      }),
    ).rejects.toThrow();
  });
});
