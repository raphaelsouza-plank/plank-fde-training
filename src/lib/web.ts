/**
 * The web tools' work: `readPage` for `read_url` and `searchWeb` for `web_search`, and
 * `fetchPage`, the fetch under `readPage`, which the scraper uses for the raw HTML.
 *
 * `fetchPage` fetches a URL a model chose, so it refuses anything that could reach inside
 * the network the app runs in: only `http(s)`, never `localhost` or a private, loopback or
 * link-local address (checked after DNS, and again on every redirect), and only HTML or
 * plain text. It stops reading after `MAX_PAGE_BYTES` and returns at most
 * `MAX_PAGE_CHARACTERS` of text.
 *
 * The check before each fetch gives a clear refusal; the default fetch also checks the
 * address it actually connects to (`publicOnlyLookup`), so a host whose DNS answer changes
 * between the two (DNS rebinding) still can't reach a private address.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { lookup as dnsLookupCallback, type LookupAddress } from "node:dns";
import { isIP, type LookupFunction } from "node:net";

import { Agent, fetch as undiciFetch } from "undici";
import { z } from "zod";

export const MAX_PAGE_BYTES = 1_000_000;
export const MAX_PAGE_CHARACTERS = 10_000;
/** Longest URL read_url takes, in characters. */
export const MAX_URL_LENGTH = 2_000;
const MAX_REDIRECTS = 5;
/** Each hop of `fetchPage`, body included, must finish within this. */
export const PAGE_TIMEOUT_MS = 10_000;
/** A Brave Search request must answer within this. */
export const SEARCH_TIMEOUT_MS = 5_000;

/** A URL `fetchPage` won't fetch, or a page it can't read. */
export class ReadPageError extends Error {
  override name = "ReadPageError";
  /** The HTTP status, when the page answered with an error (404, 500…). */
  status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** Resolves a hostname to its addresses; tests pass a fake that needs no network. */
export type Lookup = (hostname: string) => Promise<string[]>;

const defaultLookup: Lookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true })).map((entry) => entry.address);

export type FetchPageOptions = {
  fetch?: typeof fetch;
  /** Sent as the User-Agent header, so a site can tell who is reading it. */
  userAgent?: string;
  lookup?: Lookup;
  maxBytes?: number;
  timeoutMs?: number;
};

export type ReadPageOptions = FetchPageOptions & { maxCharacters?: number };

/** A page as it came over the wire, before it is turned into text. */
export type FetchedPage = {
  /** The URL the page was finally read from, after redirects. */
  url: string;
  /** The body: HTML, or plain text when `isHtml` is false. */
  html: string;
  isHtml: boolean;
  /** True when the body was longer than the byte limit. */
  truncated: boolean;
};

export const PageSchema = z.object({
  /** The URL the page was read from, after redirects. */
  url: z.string(),
  title: z.string(),
  text: z.string(),
  /** True when the page was longer than the byte or character limit. */
  truncated: z.boolean(),
});
export type Page = z.infer<typeof PageSchema>;

/** True for loopback, private, link-local, unspecified and similar non-public addresses. */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    return (
      a === 0 || // "this" network
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local, including cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224 // multicast and reserved
    );
  }
  const lower = address.toLowerCase();
  // An IPv4 address written as IPv6 is judged as IPv4, in either spelling:
  // ::ffff:10.0.0.1, or ::ffff:a00:1 as the URL parser rewrites it. So is one in the
  // NAT64 well-known prefix (64:ff9b::/96), which a NAT64 gateway connects to.
  const dotted = lower.match(/^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted?.[1]) return isPrivateAddress(dotted[1]);
  const hex = lower.match(
    /^(?:::ffff:|64:ff9b::)([\da-f]{1,4}):([\da-f]{1,4})$/,
  );
  if (hex?.[1] && hex[2]) {
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    return isPrivateAddress(
      `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`,
    );
  }
  return (
    lower === "::" ||
    lower === "::1" ||
    /^f[cd]/.test(lower) || // unique local fc00::/7
    /^fe[89ab]/.test(lower) // link-local fe80::/10
  );
}

/**
 * Throws unless `url` is http(s) on a host that resolves only to public addresses: the
 * rule every page `fetchPage` reads is held to, and the browser agent's bounds too.
 */
export async function checkUrl(
  url: URL,
  lookup: Lookup = defaultLookup,
): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ReadPageError(
      `Only http and https URLs can be read, not ${url.protocol}`,
    );
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new ReadPageError("Local addresses can't be read.");
  }
  const addresses = isIP(hostname) ? [hostname] : await lookup(hostname);
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new ReadPageError(
      `${hostname} is a private or local address, which can't be read.`,
    );
  }
}

/**
 * A `dns.lookup` for socket connections that fails when any address of the host is
 * private, so the connection can only ever go to the public address that was checked.
 */
export function publicOnlyLookup(
  resolve: typeof dnsLookupCallback = dnsLookupCallback,
): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, found) => {
      const addresses = found as unknown as LookupAddress[];
      if (error) return callback(error, "", 0);
      if (
        addresses.length === 0 ||
        addresses.some((entry) => isPrivateAddress(entry.address))
      ) {
        return callback(
          new ReadPageError(
            `${hostname} is a private or local address, which can't be read.`,
          ),
          "",
          0,
        );
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
}

const publicOnlyAgent = new Agent({ connect: { lookup: publicOnlyLookup() } });

/** The default fetch for `fetchPage`: connections go only to public addresses. */
const publicOnlyFetch = ((input: URL, init?: RequestInit) =>
  undiciFetch(input, {
    ...(init as Parameters<typeof undiciFetch>[1]),
    dispatcher: publicOnlyAgent,
  })) as unknown as typeof fetch;

/** Turns a fetch or body-read failure into a ReadPageError the model can read. */
function pageError(error: unknown, timeoutMs: number): ReadPageError {
  if (error instanceof ReadPageError) return error;
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return new ReadPageError(
        `The page took longer than ${timeoutMs / 1000} seconds to load.`,
      );
    }
    // A refused connection comes wrapped: fetch failed, caused by our lookup's error.
    if (error.cause instanceof ReadPageError) return error.cause;
    return new ReadPageError(`The page could not be read: ${error.message}`);
  }
  return new ReadPageError("The page could not be read.");
}

/** The body's first `maxBytes` bytes, and whether there was more. */
async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - size));
      size = maxBytes;
      truncated = true;
      // Stop the download: the rest of the page is never read.
      await reader.cancel();
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  // Pagination arrows, so a next link written as an entity still reads as one.
  laquo: "«",
  raquo: "»",
  lsaquo: "‹",
  rsaquo: "›",
};

/** HTML or XML text with its named and numeric entities decoded; an invalid one is kept. */
export function decodeEntities(text: string): string {
  return text.replace(
    /&(#x[\da-f]+|#\d+|[a-z]+);/gi,
    (entity, name: string) => {
      if (name[0] === "#") {
        const code =
          name[1]?.toLowerCase() === "x"
            ? parseInt(name.slice(2), 16)
            : parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : entity;
      }
      return ENTITIES[name.toLowerCase()] ?? entity;
    },
  );
}

/** Elements whose content is not visible text: skipped up to their closing tag. */
const HIDDEN_ELEMENTS = new Set(["script", "style", "noscript", "template"]);

/** Elements that start a new line of text. */
const BLOCK_ELEMENTS = new Set([
  "p",
  "div",
  "br",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "tr",
  "section",
  "article",
]);

/**
 * The visible text of an HTML document, without scripts, styles, comments or tags.
 *
 * It is one forward scan: every search starts where the last one ended, so the time is
 * linear in the page's length. Regular expressions over the whole page were quadratic on
 * hostile input, such as thousands of unclosed `<script` tags, and could block the event
 * loop, which a fetch timeout cannot interrupt. An unclosed tag, comment or hidden
 * element ends the text there.
 */
export function htmlToText(html: string): { title: string; text: string } {
  const lower = html.toLowerCase();
  const parts: string[] = [];
  let title = "";
  let titleSearched = false;
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf("<", i);
    if (open === -1) {
      parts.push(html.slice(i));
      break;
    }
    parts.push(html.slice(i, open));
    if (lower.startsWith("<!--", open)) {
      const close = lower.indexOf("-->", open + 4);
      if (close === -1) break;
      parts.push(" ");
      i = close + 3;
      continue;
    }
    const end = html.indexOf(">", open + 1);
    if (end === -1) break;
    // The tag's name, read from the tag alone, so this costs only the tag's length.
    const name =
      /^\/?([a-z][a-z0-9]*)/.exec(lower.slice(open + 1, end))?.[1] ?? "";
    const closing = lower[open + 1] === "/";
    i = end + 1;
    if (!closing && HIDDEN_ELEMENTS.has(name)) {
      const closeTag = lower.indexOf(`</${name}`, i);
      if (closeTag === -1) break;
      const closeEnd = html.indexOf(">", closeTag);
      if (closeEnd === -1) break;
      parts.push(" ");
      i = closeEnd + 1;
      continue;
    }
    if (!closing && name === "title" && !titleSearched) {
      // Searched once only, so many unclosed <title> tags can't each scan the page.
      titleSearched = true;
      const closeTag = lower.indexOf("</title", i);
      title = html.slice(i, closeTag === -1 ? i : closeTag);
    }
    parts.push(BLOCK_ELEMENTS.has(name) ? "\n" : " ");
  }
  const text = decodeEntities(parts.join(""))
    .split(/\r?\n|\r/)
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return { title: decodeEntities(title).replace(/\s+/g, " ").trim(), text };
}

/**
 * Fetches a public web page: its HTML (or plain text) and the address it was finally
 * read from. It refuses private and local addresses, checks every redirect the same way,
 * reads at most `maxBytes`, and throws ReadPageError, with the status for an error
 * answer such as a 404, for anything it refuses or can't read.
 */
export async function fetchPage(
  address: string,
  options: FetchPageOptions = {},
): Promise<FetchedPage> {
  const fetchFn = options.fetch ?? publicOnlyFetch;
  const timeoutMs = options.timeoutMs ?? PAGE_TIMEOUT_MS;
  const lookup = options.lookup ?? defaultLookup;
  const maxBytes = options.maxBytes ?? MAX_PAGE_BYTES;

  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new ReadPageError(`"${address}" is not a valid URL.`);
  }

  // Redirects are followed by hand, so every hop is checked like the first URL.
  let response: Response;
  for (let hops = 0; ; hops += 1) {
    await checkUrl(url, lookup);
    try {
      // One timeout per hop; it also covers reading the body of the last one.
      response = await fetchFn(url, {
        redirect: "manual",
        headers: {
          accept: "text/html, text/plain;q=0.9",
          ...(options.userAgent ? { "user-agent": options.userAgent } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw pageError(error, timeoutMs);
    }
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) break;
    if (hops >= MAX_REDIRECTS) {
      throw new ReadPageError(`More than ${MAX_REDIRECTS} redirects.`);
    }
    try {
      url = new URL(location, url);
    } catch {
      throw new ReadPageError("The page redirected to an invalid URL.");
    }
  }

  if (!response.ok) {
    await response.body?.cancel();
    throw new ReadPageError(
      `The page answered ${response.status}.`,
      response.status,
    );
  }
  const type = (response.headers.get("content-type") ?? "")
    .split(";")[0]!
    .trim()
    .toLowerCase();
  const isHtml = type === "text/html" || type === "application/xhtml+xml";
  if (!isHtml && type !== "text/plain") {
    await response.body?.cancel();
    throw new ReadPageError(
      `Only HTML and plain-text pages can be read, not ${type || "an unknown type"}.`,
    );
  }

  let bytes: Uint8Array;
  let cut: boolean;
  try {
    ({ bytes, truncated: cut } = await readCapped(response, maxBytes));
  } catch (error) {
    throw pageError(error, timeoutMs);
  }
  return {
    url: url.toString(),
    html: new TextDecoder().decode(bytes),
    isHtml,
    truncated: cut,
  };
}

/** Reads a public web page as text; throws ReadPageError for anything it refuses. */
export async function readPage(
  address: string,
  options: ReadPageOptions = {},
): Promise<Page> {
  const maxCharacters = options.maxCharacters ?? MAX_PAGE_CHARACTERS;
  const page = await fetchPage(address, options);
  const { title, text } = page.isHtml
    ? htmlToText(page.html)
    : { title: "", text: page.html.trim() };
  return {
    url: page.url,
    title,
    text: text.slice(0, maxCharacters),
    truncated: page.truncated || text.length > maxCharacters,
  };
}

export const BRAVE_SEARCH_URL =
  "https://api.search.brave.com/res/v1/web/search";

export type SearchResult = { title: string; url: string; description: string };

const BraveResponseSchema = z.object({
  web: z
    .object({
      results: z.array(
        z.object({
          title: z.string(),
          url: z.string(),
          description: z.string().default(""),
        }),
      ),
    })
    .optional(),
});

/** Searches the web with Brave Search and returns the top `count` results. */
export async function searchWeb(
  query: string,
  options: {
    apiKey: string;
    fetch?: typeof fetch;
    count?: number;
    timeoutMs?: number;
  },
): Promise<SearchResult[]> {
  const url = new URL(BRAVE_SEARCH_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(options.count ?? 5));
  const response = await (options.fetch ?? fetch)(url, {
    headers: {
      accept: "application/json",
      "x-subscription-token": options.apiKey,
    },
    signal: AbortSignal.timeout(options.timeoutMs ?? SEARCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Brave Search answered ${response.status}.`);
  }
  const data = BraveResponseSchema.parse(await response.json());
  return (data.web?.results ?? []).map(({ title, url, description }) => ({
    title: htmlToText(title).text,
    url,
    description: htmlToText(description).text,
  }));
}
