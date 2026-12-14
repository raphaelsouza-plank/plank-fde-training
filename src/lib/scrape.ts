import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for `pnpm scrape`.
import { fetchPage, htmlToText, type FetchPageOptions } from "./web.ts";

/**
 * Structured records from web pages. `scrape` fetches a page with `fetchPage` (public
 * addresses only, every redirect checked, the body capped), hands its text to a model
 * with the schema of one record, validates what comes back, then follows the page's
 * next link (`nextLink`) for as many pages as it is allowed. The schema and the
 * instruction to copy every value exactly as the page writes it do the extraction.
 */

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

export type ScrapeOptions = FetchPageOptions & {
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
};

/**
 * Scrapes records of the shape `Item` from `url` and the pages after it: each page is
 * fetched, its text (cut to `limit` characters) goes to `model` with the schema, the
 * records come back validated, then its next link is followed, up to `pages` pages. A
 * page with no records adds none; a page that can't be fetched (a 404, a private
 * address) throws fetchPage's ReadPageError.
 */
export async function scrape<Item extends z.ZodType>(
  url: string,
  Item: Item,
  model: LanguageModel,
  options: ScrapeOptions = {},
): Promise<z.infer<Item>[]> {
  const pages = options.pages ?? SCRAPE_PAGES;
  const limit = options.limit ?? SCRAPE_TEXT_LIMIT;
  const schema = z.object({ items: z.array(Item) });
  const items: z.infer<Item>[] = [];
  const seen = new Set<string>();
  let next: string | null = url;

  for (let read = 0; next && read < pages; read += 1) {
    const page = await fetchPage(next, options);
    seen.add(page.url);
    const full = page.isHtml ? htmlToText(page.html).text : page.html.trim();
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
    options.onPage?.({
      url: page.url,
      items: found.length,
      cut: page.truncated || full.length > limit,
    });

    next = page.isHtml ? nextLink(page.html, page.url) : null;
    if (next && seen.has(next)) next = null;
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
