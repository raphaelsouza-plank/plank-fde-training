/**
 * The web tools' work: `readPage` for `read_url` and `searchWeb` for `web_search`.
 *
 * `readPage` fetches a URL a model chose, so it refuses anything that could reach inside
 * the network the app runs in: only `http(s)`, never `localhost` or a private, loopback or
 * link-local address (checked after DNS, and again on every redirect), and only HTML or
 * plain text. It stops reading after `MAX_PAGE_BYTES` and returns at most
 * `MAX_PAGE_CHARACTERS` of text.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

import { z } from "zod";

export const MAX_PAGE_BYTES = 1_000_000;
export const MAX_PAGE_CHARACTERS = 10_000;
const MAX_REDIRECTS = 5;

/** A URL `readPage` won't fetch, or a page it can't read. */
export class ReadPageError extends Error {
  override name = "ReadPageError";
}

/** Resolves a hostname to its addresses; tests pass a fake that needs no network. */
export type Lookup = (hostname: string) => Promise<string[]>;

const defaultLookup: Lookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true })).map((entry) => entry.address);

export type ReadPageOptions = {
  fetch?: typeof fetch;
  lookup?: Lookup;
  maxBytes?: number;
  maxCharacters?: number;
};

export type Page = {
  /** The URL the page was read from, after redirects. */
  url: string;
  title: string;
  text: string;
  /** True when the page was longer than the byte or character limit. */
  truncated: boolean;
};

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
  // ::ffff:10.0.0.1, or ::ffff:a00:1 as the URL parser rewrites it.
  const dotted = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted?.[1]) return isPrivateAddress(dotted[1]);
  const hex = lower.match(/^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/);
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

/** Throws unless `url` is http(s) on a host that resolves only to public addresses. */
async function checkUrl(url: URL, lookup: Lookup): Promise<void> {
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
};

function decodeEntities(text: string): string {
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

/** The visible text of an HTML document, without scripts, styles or tags. */
export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities(
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "",
  )
    .replace(/\s+/g, " ")
    .trim();
  const text = decodeEntities(
    html
      .replace(/<(script|style|noscript|template)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<\/?(p|div|br|li|h[1-6]|tr|section|article)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
  return { title, text };
}

/** Reads a public web page as text; throws ReadPageError for anything it refuses. */
export async function readPage(
  address: string,
  options: ReadPageOptions = {},
): Promise<Page> {
  const fetchPage = options.fetch ?? fetch;
  const lookup = options.lookup ?? defaultLookup;
  const maxBytes = options.maxBytes ?? MAX_PAGE_BYTES;
  const maxCharacters = options.maxCharacters ?? MAX_PAGE_CHARACTERS;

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
    response = await fetchPage(url, {
      redirect: "manual",
      headers: { accept: "text/html, text/plain;q=0.9" },
    });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) break;
    if (hops >= MAX_REDIRECTS) {
      throw new ReadPageError(`More than ${MAX_REDIRECTS} redirects.`);
    }
    url = new URL(location, url);
  }

  if (!response.ok) {
    throw new ReadPageError(`The page answered ${response.status}.`);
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

  const { bytes, truncated: cut } = await readCapped(response, maxBytes);
  const body = new TextDecoder().decode(bytes);
  const { title, text } = isHtml
    ? htmlToText(body)
    : { title: "", text: body.trim() };
  return {
    url: url.toString(),
    title,
    text: text.slice(0, maxCharacters),
    truncated: cut || text.length > maxCharacters,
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
  options: { apiKey: string; fetch?: typeof fetch; count?: number },
): Promise<SearchResult[]> {
  const url = new URL(BRAVE_SEARCH_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(options.count ?? 5));
  const response = await (options.fetch ?? fetch)(url, {
    headers: {
      accept: "application/json",
      "x-subscription-token": options.apiKey,
    },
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
