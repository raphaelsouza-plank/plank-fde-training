import { describe, expect, it } from "vitest";

import type { lookup as dnsLookup } from "node:dns";

import {
  BRAVE_SEARCH_URL,
  fetchPage,
  htmlToText,
  isPrivateAddress,
  MAX_PAGE_BYTES,
  publicOnlyLookup,
  readPage,
  ReadPageError,
  searchWeb,
} from "@/lib/web";

/** A DNS lookup that never touches the network: every host is a public address. */
const publicLookup = async () => ["93.184.216.34"];

/** A fake fetch that records each request and answers with `respond(url)`. */
function fakeFetch(respond: (url: URL) => Response) {
  const requests: { url: URL; init?: RequestInit }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ url, init });
    return respond(url);
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

const html = (body: string) =>
  new Response(body, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });

describe("readPage: refusals", () => {
  it.each([
    ["ftp://example.com/file", "Only http and https URLs"],
    ["file:///etc/passwd", "Only http and https URLs"],
    ["javascript:alert(1)", "Only http and https URLs"],
    ["not a url", "is not a valid URL"],
    ["http://localhost:3000/admin", "Local addresses"],
    ["http://app.localhost/", "Local addresses"],
    ["http://127.0.0.1/", "private or local address"],
    ["http://10.0.0.5/", "private or local address"],
    ["http://172.16.0.1/", "private or local address"],
    ["http://192.168.1.1/", "private or local address"],
    ["http://169.254.169.254/latest/meta-data", "private or local address"],
    ["http://[::1]/", "private or local address"],
    ["http://[fd00::1]/", "private or local address"],
    ["http://[::ffff:10.0.0.1]/", "private or local address"],
  ])("refuses %s before fetching", async (url, message) => {
    const { fetch, requests } = fakeFetch(() => html("never"));
    await expect(
      readPage(url, { fetch, lookup: publicLookup }),
    ).rejects.toThrow(message);
    expect(requests).toHaveLength(0);
  });

  it("refuses a public name that resolves to a private address", async () => {
    const { fetch, requests } = fakeFetch(() => html("never"));
    await expect(
      readPage("https://internal.example.com/", {
        fetch,
        lookup: async () => ["10.1.2.3"],
      }),
    ).rejects.toThrow("internal.example.com is a private or local address");
    expect(requests).toHaveLength(0);
  });

  it("refuses a redirect to a private address, without following it", async () => {
    const { fetch, requests } = fakeFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        }),
    );
    await expect(
      readPage("https://example.com/go", { fetch, lookup: publicLookup }),
    ).rejects.toThrow("private or local address");
    expect(requests.map((request) => request.url.hostname)).toEqual([
      "example.com",
    ]);
    expect(requests[0]?.init?.redirect).toBe("manual");
  });

  it("refuses content that is not HTML or plain text", async () => {
    const { fetch } = fakeFetch(
      () =>
        new Response("%PDF-1.7", {
          headers: { "content-type": "application/pdf" },
        }),
    );
    await expect(
      readPage("https://example.com/report.pdf", {
        fetch,
        lookup: publicLookup,
      }),
    ).rejects.toThrow(
      "Only HTML and plain-text pages can be read, not application/pdf.",
    );
  });

  it("reports an error status", async () => {
    const { fetch } = fakeFetch(() => new Response("gone", { status: 404 }));
    await expect(
      readPage("https://example.com/missing", { fetch, lookup: publicLookup }),
    ).rejects.toThrow(ReadPageError);
  });
});

describe("readPage: reading", () => {
  it("returns the title and visible text, without scripts, styles or tags", async () => {
    const { fetch } = fakeFetch(() =>
      html(`<html><head><title>Leave &amp; Holidays</title>
        <style>p { color: red }</style><script>alert("x")</script></head>
        <body><h1>Time off</h1><p>Book leave <b>two weeks</b> ahead.</p>
        <!-- hidden --></body></html>`),
    );
    const page = await readPage("https://example.com/leave", {
      fetch,
      lookup: publicLookup,
    });
    expect(page).toEqual({
      url: "https://example.com/leave",
      title: "Leave & Holidays",
      text: "Leave & Holidays\nTime off\nBook leave two weeks ahead.",
      truncated: false,
    });
  });

  it("follows a public redirect and reports the final URL", async () => {
    const { fetch } = fakeFetch((url) =>
      url.pathname === "/old"
        ? new Response(null, { status: 301, headers: { location: "/new" } })
        : new Response("plain text", {
            headers: { "content-type": "text/plain" },
          }),
    );
    const page = await readPage("https://example.com/old", {
      fetch,
      lookup: publicLookup,
    });
    expect(page.url).toBe("https://example.com/new");
    expect(page.text).toBe("plain text");
  });

  it(`stops reading after ${MAX_PAGE_BYTES} bytes and cancels the download`, async () => {
    let sent = 0;
    let cancelled = false;
    // An endless body in 64 KB chunks: only the cap ends the read.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 65_536;
        controller.enqueue(new Uint8Array(65_536).fill(0x61)); // "a"
      },
      cancel() {
        cancelled = true;
      },
    });
    const { fetch } = fakeFetch(
      () => new Response(body, { headers: { "content-type": "text/plain" } }),
    );
    const page = await readPage("https://example.com/huge", {
      fetch,
      lookup: publicLookup,
      maxCharacters: Infinity,
    });
    expect(page.text).toHaveLength(MAX_PAGE_BYTES);
    expect(page.truncated).toBe(true);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(MAX_PAGE_BYTES + 2 * 65_536);
  });

  it("returns at most 10,000 characters of text", async () => {
    const { fetch } = fakeFetch(
      () =>
        new Response("b".repeat(25_000), {
          headers: { "content-type": "text/plain" },
        }),
    );
    const page = await readPage("https://example.com/long", {
      fetch,
      lookup: publicLookup,
    });
    expect(page.text).toHaveLength(10_000);
    expect(page.truncated).toBe(true);
  });
});

describe("fetchPage", () => {
  it("returns the HTML and the address the page was finally read from, after a checked redirect", async () => {
    const { fetch, requests } = fakeFetch((url) =>
      url.pathname === "/old"
        ? new Response(null, {
            status: 301,
            headers: { location: "/suppliers?page=1" },
          })
        : html("<h1>Suppliers</h1><a href='?page=2'>Next</a>"),
    );
    const page = await fetchPage("https://example.com/old", {
      fetch,
      lookup: publicLookup,
    });
    expect(page).toEqual({
      url: "https://example.com/suppliers?page=1",
      html: "<h1>Suppliers</h1><a href='?page=2'>Next</a>",
      isHtml: true,
      truncated: false,
    });
    expect(requests.map((request) => request.init?.redirect)).toEqual([
      "manual",
      "manual",
    ]);
  });

  it("refuses a redirect to a private address", async () => {
    const { fetch, requests } = fakeFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        }),
    );
    await expect(
      fetchPage("https://example.com/go", { fetch, lookup: publicLookup }),
    ).rejects.toThrow("private or local address");
    expect(requests).toHaveLength(1);
  });

  it("caps the bytes it reads", async () => {
    const { fetch } = fakeFetch(() => html("x".repeat(5_000)));
    const page = await fetchPage("https://example.com/huge", {
      fetch,
      lookup: publicLookup,
      maxBytes: 1_000,
    });
    expect(page.html).toHaveLength(1_000);
    expect(page.truncated).toBe(true);
  });

  it("throws a ReadPageError with the status for a page that isn't there", async () => {
    const { fetch } = fakeFetch(
      () => new Response("Not found", { status: 404 }),
    );
    const error = await fetchPage("https://example.com/missing", {
      fetch,
      lookup: publicLookup,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ReadPageError);
    expect(error).toMatchObject({
      message: "The page answered 404.",
      status: 404,
    });
  });
});

describe("isPrivateAddress", () => {
  it.each(["8.8.8.8", "93.184.216.34", "2606:4700::1111"])(
    "%s is public",
    (address) => expect(isPrivateAddress(address)).toBe(false),
  );
  it.each([
    "0.0.0.0",
    "100.64.0.1",
    "172.31.255.255",
    "224.0.0.1",
    "fe80::1",
    "::ffff:a00:1",
    "::ffff:7f00:1",
  ])("%s is not public", (address) =>
    expect(isPrivateAddress(address)).toBe(true),
  );

  it("refuses a NAT64 address that embeds a private IPv4", async () => {
    expect(isPrivateAddress("64:ff9b::a9fe:a9fe")).toBe(true);
    expect(isPrivateAddress("64:ff9b::a00:1")).toBe(true);
    expect(isPrivateAddress("64:ff9b::808:808")).toBe(false);

    const { fetch, requests } = fakeFetch(() => html("never"));
    await expect(
      readPage("http://[64:ff9b::a00:1]/", { fetch, lookup: publicLookup }),
    ).rejects.toBeInstanceOf(ReadPageError);
    expect(requests).toHaveLength(0);

    const redirect = fakeFetch(
      () =>
        new Response(null, { status: 302, headers: { location: "http://[" } }),
    );
    await expect(
      fetchPage("https://example.com/go", {
        fetch: redirect.fetch,
        lookup: publicLookup,
      }),
    ).rejects.toBeInstanceOf(ReadPageError);
  });
});

describe("searchWeb", () => {
  it("sends a GET to Brave with the query, the count and the key in its header", async () => {
    const { fetch, requests } = fakeFetch(() =>
      Response.json({ web: { results: [] } }),
    );
    await searchWeb("refund policy & limits", { apiKey: "BSA-test", fetch });

    expect(requests).toHaveLength(1);
    const [{ url, init }] = requests as [{ url: URL; init?: RequestInit }];
    expect(`${url.origin}${url.pathname}`).toBe(BRAVE_SEARCH_URL);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: "refund policy & limits",
      count: "5",
    });
    expect(init?.method ?? "GET").toBe("GET");
    expect(init?.headers).toEqual({
      accept: "application/json",
      "x-subscription-token": "BSA-test",
    });
  });

  it("returns title, URL and description of each result, without Brave's markup", async () => {
    const { fetch } = fakeFetch(() =>
      Response.json({
        web: {
          results: [
            {
              title: "Refund <strong>policy</strong>",
              url: "https://example.com/refunds",
              description:
                "How <strong>refunds</strong> work &amp; who approves them.",
              extra: "ignored",
            },
          ],
        },
      }),
    );
    expect(
      await searchWeb("refunds", { apiKey: "k", fetch, count: 1 }),
    ).toEqual([
      {
        title: "Refund policy",
        url: "https://example.com/refunds",
        description: "How refunds work & who approves them.",
      },
    ]);
  });

  it("returns no results when Brave sends no web section", async () => {
    const { fetch } = fakeFetch(() =>
      Response.json({ query: { original: "x" } }),
    );
    expect(await searchWeb("x", { apiKey: "k", fetch })).toEqual([]);
  });

  it("throws when Brave answers with an error", async () => {
    const { fetch } = fakeFetch(() => new Response("bad key", { status: 401 }));
    await expect(searchWeb("x", { apiKey: "wrong", fetch })).rejects.toThrow(
      "Brave Search answered 401.",
    );
  });
});

/** A fetch that never answers on its own: it rejects only when its signal aborts. */
const hangingFetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  })) as typeof globalThis.fetch;

describe("readPage: DNS rebinding and timeouts", () => {
  /** A fake dns.lookup answering with `addresses`, as an `all: true` lookup does. */
  const resolver = (addresses: string[]) =>
    ((
      _hostname: string,
      _options: unknown,
      callback: (error: null, addresses: object[]) => void,
    ) =>
      callback(
        null,
        addresses.map((address) => ({
          address,
          family: address.includes(":") ? 6 : 4,
        })),
      )) as unknown as typeof dnsLookup;

  it("connects only to the public address it checked", async () => {
    const lookup = publicOnlyLookup(resolver(["93.184.216.34"]));
    const result = await new Promise((resolve, reject) =>
      lookup("example.com", { family: 0 }, (error, address, family) =>
        error ? reject(error) : resolve({ address, family }),
      ),
    );
    expect(result).toEqual({ address: "93.184.216.34", family: 4 });
  });

  it("refuses the connection when the answer now holds a private address", async () => {
    // The check saw a public address; at connect time the DNS answer has changed.
    const lookup = publicOnlyLookup(
      resolver(["93.184.216.34", "169.254.169.254"]),
    );
    const error = await new Promise((resolve) =>
      lookup("rebind.example", { family: 0 }, (failure) => resolve(failure)),
    );
    expect(error).toBeInstanceOf(ReadPageError);
    expect(String(error)).toContain(
      "rebind.example is a private or local address",
    );
  });

  it("reports a connection refused at connect time as the refusal, not a fetch error", async () => {
    const fetch = (async () => {
      throw new TypeError("fetch failed", {
        cause: new ReadPageError(
          "rebind.example is a private or local address, which can't be read.",
        ),
      });
    }) as typeof globalThis.fetch;
    await expect(
      readPage("https://rebind.example/", { fetch, lookup: publicLookup }),
    ).rejects.toThrow("rebind.example is a private or local address");
  });

  it("gives up on a server that never answers", async () => {
    await expect(
      readPage("https://slow.example/", {
        fetch: hangingFetch,
        lookup: publicLookup,
        timeoutMs: 50,
      }),
    ).rejects.toThrow("The page took longer than 0.05 seconds to load.");
  });

  it("gives up on a body that stops arriving", async () => {
    const fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("partial"));
          // Like a real fetch, the timeout signal also stops the body.
          init?.signal?.addEventListener("abort", () =>
            controller.error(init.signal?.reason),
          );
        },
      });
      return new Response(body, { headers: { "content-type": "text/plain" } });
    }) as typeof globalThis.fetch;
    await expect(
      readPage("https://trickle.example/", {
        fetch,
        lookup: publicLookup,
        timeoutMs: 50,
      }),
    ).rejects.toThrow("The page took longer than 0.05 seconds to load.");
  });
});

describe("searchWeb: timeout", () => {
  it("gives up when Brave does not answer in time", async () => {
    await expect(
      searchWeb("x", { apiKey: "k", fetch: hangingFetch, timeoutMs: 50 }),
    ).rejects.toThrow();
  });
});

describe("htmlToText", () => {
  it("keeps visible text, drops hidden elements and comments, and breaks lines at blocks", () => {
    expect(
      htmlToText(
        "<TITLE>A &amp; B</TITLE><Script type=x>bad()</SCRIPT><p>One</p>" +
          "<!-- note --><div>Two&nbsp; <b>three</b></div><style>p{}</style>",
      ),
    ).toEqual({ title: "A & B", text: "A & B\nOne\nTwo three" });
  });

  it("ends the text at an unclosed tag, comment or script", () => {
    expect(htmlToText("<p>Kept</p><script>never closed").text).toBe("Kept");
    expect(htmlToText("<p>Kept</p><!-- never closed").text).toBe("Kept");
    expect(htmlToText("<p>Kept</p><a href=").text).toBe("Kept");
  });

  // Each of these made the old regular expressions rescan the rest of the page once per
  // tag: quadratic, seconds of blocked event loop on a 1 MB page.
  it.each([
    ["unclosed <script> tags", "<script>x"],
    ["unclosed comments", "<!--x"],
    ["tags without >", "<a x"],
    ["unclosed <title> tags", "<title>x"],
    ["closing tags without >", "</p"],
  ])("handles 1 MB of %s in linear time", (_, piece) => {
    const html =
      "<p>Start</p>" + piece.repeat(Math.floor(1_000_000 / piece.length));
    const started = performance.now();
    const { text } = htmlToText(html);
    expect(performance.now() - started).toBeLessThan(500);
    expect(text.startsWith("Start")).toBe(true);
  });
});
