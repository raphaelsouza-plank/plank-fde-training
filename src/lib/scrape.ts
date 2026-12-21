import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for `pnpm scrape`.
import { isAllowed, robotsFor, SCRAPER_AGENT } from "./robots.ts";
import {
  fetchPage,
  htmlToText,
  ReadPageError,
  type FetchPageOptions,
} from "./web.ts";

/**
 * Structured records from web pages. `scrape` fetches a page with `fetchPage` (public
 * addresses only, every redirect checked, the body capped), hands the text of the part
 * that holds the records to a model with the schema of one record, validates what comes
 * back, then follows the page's next link (`nextLink`) for as many pages as it is
 * allowed. The schema and the instruction to copy every value exactly as the page writes
 * it do the extraction.
 *
 * It reads politely: it names itself (SCRAPER_USER_AGENT), refuses what a site's
 * robots.txt disallows, and waits between pages, at least SCRAPE_DELAY_MS or the site's
 * Crawl-delay. Records are cached by address for the life of the process, so a page read
 * twice costs one fetch and one model call.
 *
 * Content a page draws with JavaScript isn't in its HTML, so this scraper doesn't see it.
 * A rendering service such as Firecrawl (paid) fetches, renders and cleans such pages.
 */

/** The User-Agent every scraper request sends: the tool's name, nothing personal. */
export const SCRAPER_USER_AGENT = `${SCRAPER_AGENT}/1.0`;

/** The least time between two page requests of one run. */
export const SCRAPE_DELAY_MS = 1_000;

/** The longest wait a site's Crawl-delay can ask for; a run never waits longer. */
export const MAX_CRAWL_DELAY_MS = 60_000;

/** Characters of each page's text the model gets by default. */
export const SCRAPE_TEXT_LIMIT = 12_000;

/** Pages `scrape` reads by default: the first one only. */
export const SCRAPE_PAGES = 1;

/** Output tokens one page's extraction may use at most. */
export const SCRAPE_MAX_OUTPUT_TOKENS = 4_000;

/** Link texts that mean "the next page", once arrows and spaces are set aside. */
const NEXT_WORDS =
  /^(?:next|more|older)(?:\s+(?:page|pages|posts|entries|results|items))?$/i;
/** Arrows a next link may be, or carry beside its word. */
const NEXT_ARROWS = /[›»]/g;

/** One `<a>` or `<link>` tag's attributes, by lower-cased name. */
function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of tag.matchAll(
    /([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
  )) {
    found[match[1]!.toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return found;
}

/** An href resolved against the page's address, when it leads to another web page. */
function resolve(href: string | undefined, base: string): string | null {
  if (!href || href.startsWith("#")) return null;
  let url: URL;
  try {
    url = new URL(href.replace(/&amp;/g, "&"), base);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.hash = "";
  const here = new URL(base);
  here.hash = "";
  return url.toString() === here.toString() ? null : url.toString();
}

const isNextRel = (rel: string | undefined) =>
  (rel ?? "").toLowerCase().split(/\s+/).includes("next");

/**
 * The link a page calls next, resolved against the page's address `base`: a `<link>` or
 * `<a>` with rel="next" first, otherwise the first `<a>` whose text is next, more or
 * older (alone, or with "page", "posts" and the like), or only an arrow, › or ». Null
 * when there is none, or it leads back to the same page.
 */
export function nextLink(html: string, base: string): string | null {
  for (const [tag] of html.matchAll(/<(?:a|link)\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    if (isNextRel(attrs.rel)) {
      const url = resolve(attrs.href, base);
      if (url) return url;
    }
  }
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const text = htmlToText(match[2]!).text.replace(/\s+/g, " ").trim();
    const word = text.replace(NEXT_ARROWS, "").trim();
    const arrowOnly = word === "" && text !== "";
    if (!arrowOnly && !NEXT_WORDS.test(word)) continue;
    const url = resolve(attributes(`<a ${match[1]}>`).href, base);
    if (url) return url;
  }
  return null;
}

export const SCRAPE_PROMPT = `You extract records from a web page's text. The first line of the message is the page's address; the rest is its text.

Return every record the page holds, in the shape the schema gives, one item per record. Copy each value exactly as the page writes it: the same words, numbers, symbols, capitals and order. Never reformat, translate, summarise, convert or complete a value. A field the page doesn't state is null; never guess one.

If the page holds no matching records, return an empty list.`;

export type ScrapeOptions = Omit<FetchPageOptions, "userAgent"> & {
  /** Waits between pages; tests pass one that doesn't really wait. */
  wait?: (ms: number) => Promise<void>;
  /** Pages to read at most, following each page's next link: 1 by default. */
  pages?: number;
  /** Characters of each page's text the model gets: 12,000 by default. */
  limit?: number;
  /** Each page once its records are extracted. */
  onPage?: (page: ScrapedPage) => void;
};

/** What `scrape` read from one page. */
export type ScrapedPage = {
  url: string;
  /** Records the page gave. */
  items: number;
  /**
   * True when the model saw only part of the page: its text passed `limit`, or its body
   * passed the byte cap, so records further down were never read.
   */
  cut: boolean;
  /** Characters of text the model got: 0 for a page served from the cache. */
  characters: number;
  /** True when the records came from the cache: no fetch, no model call. */
  cached: boolean;
};

/** Tags whose content is never records: scripts, styles and hidden templates. */
const NEVER_RECORDS = ["script", "style", "noscript", "template", "svg"];
/** The page's own frame: its header, menus, sidebars and footer. */
const PAGE_CHROME = ["header", "nav", "footer", "aside"];
/** The longest opening tag looked into for role="main": attributes past it are ignored. */
const MAX_TAG_LENGTH = 2_000;

/**
 * Every `<tag` or `</tag` of one name, in order. A plain left-to-right scan, so its cost
 * grows with the page, never with how its tags nest or fail to close.
 */
function tagPositions(
  html: string,
  name: string,
): { at: number; closing: boolean; end: number }[] {
  const found: { at: number; closing: boolean; end: number }[] = [];
  const pattern = new RegExp(`<(/?)${name}(?=[\\s>/])`, "gi");
  for (const match of html.matchAll(pattern)) {
    const close = html.indexOf(">", match.index);
    found.push({
      at: match.index,
      closing: match[1] === "/",
      end: close === -1 ? html.length : close + 1,
    });
  }
  return found;
}

/**
 * The HTML without each element named `names`, its content included. An element that
 * never closes is cut to the end of the page when `toEnd` (a script that never ends) and
 * otherwise only its opening tag goes. Linear: each tag is looked at once.
 */
function withoutElements(html: string, names: string[], toEnd: boolean) {
  type Cut = { from: number; to: number };
  const cuts: Cut[] = [];
  for (const name of names) {
    let depth = 0;
    let from = 0;
    for (const tag of tagPositions(html, name)) {
      if (!tag.closing) {
        if (depth === 0) from = tag.at;
        depth += 1;
      } else if (depth > 0) {
        depth -= 1;
        if (depth === 0) cuts.push({ from, to: tag.end });
      }
    }
    if (depth > 0) {
      cuts.push({
        from,
        to: toEnd ? html.length : html.indexOf(">", from) + 1 || html.length,
      });
    }
  }
  if (cuts.length === 0) return html;
  cuts.sort((a, b) => a.from - b.from);
  let out = "";
  let at = 0;
  for (const cut of cuts) {
    if (cut.to <= at) continue;
    out += `${html.slice(at, Math.max(at, cut.from))} `;
    at = Math.max(at, cut.to);
  }
  return out + html.slice(at);
}

/**
 * The content of the first element that `open` matches (its opening tag starting at
 * `start` and ending at `end`), up to its own closing tag, counting nested elements of
 * the same name; to the end of the page if it never closes.
 */
function elementContent(
  html: string,
  name: string,
  start: number,
  end: number,
): string {
  let depth = 0;
  for (const tag of tagPositions(html, name)) {
    if (tag.at < start) continue;
    if (!tag.closing) depth += 1;
    else if (--depth === 0) return html.slice(end, tag.at);
  }
  return html.slice(end);
}

/** The opening tag of the page's `<main>`, or of the element marked role="main". */
function mainElement(
  html: string,
): { name: string; start: number; end: number } | null {
  const main = /<main(?=[\s>/])/i.exec(html);
  if (main) {
    const close = html.indexOf(">", main.index);
    return {
      name: "main",
      start: main.index,
      end: close === -1 ? html.length : close + 1,
    };
  }
  // Each opening tag is read once, up to its ">" or MAX_TAG_LENGTH characters.
  for (const open of html.matchAll(/<([a-z][a-z0-9-]*)/gi)) {
    const close = html.indexOf(">", open.index);
    const tagEnd =
      close === -1 ? html.length : Math.min(close, open.index + MAX_TAG_LENGTH);
    if (/\brole\s*=\s*["']?main\b/i.test(html.slice(open.index, tagEnd))) {
      return {
        name: open[1]!.toLowerCase(),
        start: open.index,
        end: close === -1 ? html.length : close + 1,
      };
    }
  }
  return null;
}

/**
 * The part of a page that holds its records, as HTML: the page's `<main>` (or the element
 * marked role="main") when it has one, otherwise its body without the header, menus,
 * sidebars and footer, so the model reads the records, not the frame around them. It
 * scans the page once per tag name, so a page built to slow regular expressions down
 * (thousands of unclosed tags) costs no more than any page of its size.
 */
export function recordsSection(html: string): string {
  const page = withoutElements(html, NEVER_RECORDS, true);
  const main = mainElement(page);
  if (main) {
    return withoutElements(
      elementContent(page, main.name, main.start, main.end),
      ["nav"],
      false,
    );
  }
  const body = /<body(?=[\s>/])/i.exec(page);
  const content = body
    ? elementContent(
        page,
        "body",
        body.index,
        page.indexOf(">", body.index) + 1 || page.length,
      )
    : page;
  return withoutElements(content, PAGE_CHROME, false);
}

type CachedPage = { url: string; items: unknown[]; next: string | null };

/** Pages the cache keeps at most; past that, the oldest goes. */
export const MAX_CACHED_PAGES = 500;

/**
 * Records by schema and page address, for the life of the process (a `pnpm scrape` run,
 * or a test): a page read again costs nothing. At most MAX_CACHED_PAGES, oldest out, and
 * never stored anywhere else.
 */
const cache = new Map<string, CachedPage>();
const schemaIds = new WeakMap<z.ZodType, number>();
let nextSchemaId = 0;

function cacheKey(schema: z.ZodType, address: string): string {
  let id = schemaIds.get(schema);
  if (id === undefined) {
    id = nextSchemaId++;
    schemaIds.set(schema, id);
  }
  return `${id} ${address}`;
}

function remember(key: string, page: CachedPage): void {
  cache.delete(key);
  cache.set(key, page);
  while (cache.size > MAX_CACHED_PAGES) {
    cache.delete(cache.keys().next().value!);
  }
}

/** Forgets every cached page; for tests. */
export function clearScrapeCache(): void {
  cache.clear();
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Scrapes records of the shape `Item` from `url` and the pages after it, up to `pages`
 * pages. For each page: the cache answers if this schema already read the address;
 * otherwise robots.txt must allow it, the run waits its turn, the page is fetched, the
 * text of its records section (cut to `limit` characters) goes to `model` with the
 * schema, and the records come back validated. Then its next link is followed. A page
 * with no records adds none; a page that can't be fetched (a 404, a private address) or
 * that robots.txt disallows throws a ReadPageError.
 */
export async function scrape<Item extends z.ZodType>(
  url: string,
  Item: Item,
  model: LanguageModel,
  options: ScrapeOptions = {},
): Promise<z.infer<Item>[]> {
  const pages = options.pages ?? SCRAPE_PAGES;
  const limit = options.limit ?? SCRAPE_TEXT_LIMIT;
  const wait = options.wait ?? sleep;
  const fetchOptions: FetchPageOptions = {
    ...options,
    userAgent: SCRAPER_USER_AGENT,
  };
  const schema = z.object({ items: z.array(Item) });
  const items: z.infer<Item>[] = [];
  const seen = new Set<string>();
  let fetched = false;
  let next: string | null = url;

  for (let read = 0; next && read < pages; read += 1) {
    const hit = cache.get(cacheKey(Item, next));
    if (hit) {
      seen.add(hit.url);
      items.push(...(hit.items as z.infer<Item>[]));
      options.onPage?.({
        url: hit.url,
        items: hit.items.length,
        cut: false,
        characters: 0,
        cached: true,
      });
      next = hit.next && !seen.has(hit.next) ? hit.next : null;
      continue;
    }

    const robots = await robotsFor(next, fetchOptions);
    if (!isAllowed(robots, next)) {
      throw new ReadPageError(
        `${next} is disallowed by the site's robots.txt, so it isn't read.`,
      );
    }
    // A low rate: at least SCRAPE_DELAY_MS between pages, or the site's Crawl-delay.
    if (fetched) {
      await wait(
        Math.min(
          Math.max(SCRAPE_DELAY_MS, (robots.crawlDelay ?? 0) * 1_000),
          MAX_CRAWL_DELAY_MS,
        ),
      );
    }
    const requested: string = next;
    const page = await fetchPage(requested, fetchOptions);
    fetched = true;
    // A redirect may lead to another path or site: its robots.txt must allow it too.
    if (
      page.url !== requested &&
      !isAllowed(await robotsFor(page.url, fetchOptions), page.url)
    ) {
      throw new ReadPageError(
        `${requested} redirected to ${page.url}, which the site's robots.txt disallows, so it isn't read.`,
      );
    }
    // A next link that redirects to a page already read ends the run: reading it again
    // would cost a model call and repeat its records.
    if (seen.has(page.url)) break;
    seen.add(page.url);
    const full = page.isHtml
      ? htmlToText(recordsSection(page.html)).text
      : page.html.trim();
    const text = full.slice(0, limit);
    const { output } = await generateText({
      model,
      system: SCRAPE_PROMPT,
      prompt: `${page.url}\n\n${text}`,
      output: Output.object({ schema }),
      maxOutputTokens: SCRAPE_MAX_OUTPUT_TOKENS,
    });
    // Validated again here, so a model that skips structured output can't slip past.
    const found = schema.parse(output).items;
    items.push(...found);
    // The next link comes from the whole page: pagination often sits in its footer.
    const after: string | null = page.isHtml
      ? nextLink(page.html, page.url)
      : null;
    const entry: CachedPage = { url: page.url, items: found, next: after };
    remember(cacheKey(Item, requested), entry);
    remember(cacheKey(Item, page.url), entry);
    options.onPage?.({
      url: page.url,
      items: found.length,
      cut: page.truncated || full.length > limit,
      characters: text.length,
      cached: false,
    });

    next = after && !seen.has(after) ? after : null;
  }
  return items;
}

/**
 * A supplier, as its page states it. Every value is copied as written (hours like
 * "Mon-Fri 8:00am-6:30pm", prices like "$5.99 per page"), and null when the page
 * doesn't say.
 */
export const SupplierSchema = z.object({
  name: z
    .string()
    .nullable()
    .describe("The supplier's name, as the page writes it"),
  hours: z
    .string()
    .nullable()
    .describe("Opening hours, copied exactly as the page writes them"),
  services: z
    .array(z.string())
    .nullable()
    .describe("The services it offers, each copied exactly as written"),
  prices: z
    .array(z.string())
    .nullable()
    .describe(
      "Prices the page states, each copied exactly as written with what it is for",
    ),
  contact: z
    .string()
    .nullable()
    .describe(
      "Phone, email or address, copied exactly as the page writes them",
    ),
});

export type Supplier = z.infer<typeof SupplierSchema>;
