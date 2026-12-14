import { describe, expect, it, vi } from "vitest";

import type { Browser as PlaywrightBrowser } from "playwright-core";

import {
  bounds,
  BrowserError,
  chromeBrowser,
  MAX_WAIT_MS,
  VIEWPORT,
} from "./browser-agent";

/** Host names to addresses, with no network: everything else is public. */
const DNS: Record<string, string[]> = {
  "portal.suppliers.example": ["10.0.0.5"],
  "intranet.example": ["192.168.1.20"],
  "sneaky.example": ["93.184.216.34", "127.0.0.1"],
};
const lookup = async (hostname: string) => DNS[hostname] ?? ["93.184.216.34"];

const PORTAL = "https://portal.suppliers.example/login";

describe("bounds", () => {
  const check = bounds(PORTAL, lookup);

  it("allows the start site, a portal on the private network included", async () => {
    await expect(check(PORTAL)).resolves.toEqual({ allowed: true });
    await expect(
      check("https://portal.suppliers.example/orders?page=2"),
    ).resolves.toEqual({ allowed: true });
  });

  it("allows a public address, by the rule fetchPage uses", async () => {
    await expect(check("https://www.example.com/page")).resolves.toEqual({
      allowed: true,
    });
    await expect(check("about:blank")).resolves.toEqual({ allowed: true });
    await expect(check("data:image/png;base64,iVBORw0KGgo=")).resolves.toEqual({
      allowed: true,
    });
  });

  it.each([
    ["http://127.0.0.1:3000/admin", "private or local address"],
    ["http://192.168.1.1/", "private or local address"],
    ["http://169.254.169.254/latest/meta-data/", "private or local address"],
    ["http://[::1]:8080/", "private or local address"],
    ["http://localhost:5432/", "Local addresses can't be read"],
    ["https://intranet.example/wiki", "private or local address"],
    ["https://sneaky.example/", "private or local address"],
    // The start host on another port is another site.
    ["https://portal.suppliers.example:8443/", "private or local address"],
  ])("blocks the private address %s", async (address, reason) => {
    const verdict = await check(address);
    expect(verdict.allowed).toBe(false);
    expect(verdict.allowed === false && verdict.reason).toContain(reason);
  });

  it.each([
    "file:///etc/passwd",
    "file:///Users/me/.ssh/id_rsa",
    "chrome://settings",
    "ftp://files.example/report.pdf",
  ])("blocks the local file or other scheme %s", async (address) => {
    const verdict = await check(address);
    expect(verdict.allowed).toBe(false);
    expect(verdict.allowed === false && verdict.reason).toMatch(
      /Only http and https/,
    );
  });

  it("lets a local file start in bounds, that one file only", async () => {
    const fixture = "file:///repo/src/lib/fixtures/legacy-portal.html";
    const fromFile = bounds(fixture, lookup);
    await expect(fromFile(fixture)).resolves.toEqual({ allowed: true });
    await expect(
      fromFile(`${fixture}?invoice=INV-4411#result`),
    ).resolves.toEqual({ allowed: true });
    for (const other of [
      "file:///etc/passwd",
      "file:///repo/src/lib/fixtures/other.html",
      "file:///repo/.env.local",
    ]) {
      await expect(fromFile(other)).resolves.toMatchObject({ allowed: false });
    }
    await expect(fromFile("http://127.0.0.1/")).resolves.toMatchObject({
      allowed: false,
    });
    // A web start never lets a file in.
    await expect(check(fixture)).resolves.toMatchObject({ allowed: false });
  });

  it("blocks an address that isn't one", async () => {
    await expect(check("not a url")).resolves.toMatchObject({
      allowed: false,
    });
  });
});

/** A fake Playwright: a browser, a context and pages that record what they are asked. */
function fakePlaywright() {
  type Handler = (...args: unknown[]) => unknown;
  const calls: string[] = [];
  const makePage = (name: string) => {
    const handlers: Record<string, Handler[]> = {};
    let url = "about:blank";
    let closed = false;
    const page = {
      name,
      on: (event: string, handler: Handler) => {
        (handlers[event] ??= []).push(handler);
      },
      emit: (event: string, value?: unknown) =>
        handlers[event]?.forEach((handler) => handler(value)),
      setDefaultTimeout: () => {},
      mainFrame: () => null,
      // No error page ever follows in the fake: the wait times out at once.
      waitForEvent: async () => {
        throw new Error("Timeout");
      },
      goto: vi.fn(async (to: string) => {
        calls.push(`${name}.goto ${to}`);
        url = to;
      }),
      url: () => url,
      isClosed: () => closed,
      close: () => {
        closed = true;
        page.emit("close");
      },
      screenshot: vi.fn(async () => new Uint8Array([137, 80, 78, 71])),
      mouse: {
        click: vi.fn(async (x: number, y: number) =>
          calls.push(`${name}.click ${x},${y}`),
        ),
        wheel: vi.fn(async (dx: number, dy: number) =>
          calls.push(`${name}.wheel ${dx},${dy}`),
        ),
      },
      keyboard: {
        type: vi.fn(async (text: string) => calls.push(`${name}.type ${text}`)),
        press: vi.fn(async (key: string) => calls.push(`${name}.press ${key}`)),
      },
      waitForTimeout: vi.fn(async (ms: number) =>
        calls.push(`${name}.wait ${ms}`),
      ),
    };
    return page;
  };

  const contextHandlers: Record<string, Handler[]> = {};
  let routeHandler: Handler | null = null;
  let socketHandler: Handler | null = null;
  const pages: ReturnType<typeof makePage>[] = [];
  const context = {
    options: null as unknown,
    route: vi.fn(async (_pattern: string, handler: Handler) => {
      routeHandler = handler;
    }),
    routeWebSocket: vi.fn(async (_match: unknown, handler: Handler) => {
      socketHandler = handler;
    }),
    on: (event: string, handler: Handler) => {
      (contextHandlers[event] ??= []).push(handler);
    },
    newPage: async () => {
      const page = makePage(`page${pages.length}`);
      pages.push(page);
      return page;
    },
    close: vi.fn(async () => calls.push("context.close")),
  };
  const browser = {
    newContext: vi.fn(async (options: unknown) => {
      context.options = options;
      return context;
    }),
    close: vi.fn(async () => calls.push("browser.close")),
  };
  const launch = vi.fn(async () => browser as unknown as PlaywrightBrowser);

  /** A popup opening, as the browser would announce it. */
  const popup = () => {
    const page = makePage(`popup${pages.length}`);
    pages.push(page);
    contextHandlers.page?.forEach((handler) => handler(page));
    return page;
  };

  /** One request through the context's route, as a page would send it. */
  const request = async (
    url: string,
    answer: { status: number; headers?: Record<string, string> } = {
      status: 200,
    },
  ) => {
    const outcome: {
      aborted?: string;
      fulfilled?: boolean;
      fetched?: unknown;
    } = {};
    await routeHandler!({
      request: () => ({ url: () => url }),
      abort: async (code: string) => {
        outcome.aborted = code;
      },
      fetch: async (options: unknown) => {
        outcome.fetched = options;
        return {
          status: () => answer.status,
          headers: () => answer.headers ?? {},
        };
      },
      fulfill: async () => {
        outcome.fulfilled = true;
      },
    });
    return outcome;
  };

  const socket = async (url: string) => {
    const outcome: { closed?: unknown; connected?: boolean } = {};
    await socketHandler!({
      url: () => url,
      close: async (options: unknown) => {
        outcome.closed = options;
      },
      connectToServer: () => {
        outcome.connected = true;
      },
    });
    return outcome;
  };

  return { launch, browser, context, pages, calls, popup, request, socket };
}

const START = "https://www.example.com/";

describe("chromeBrowser", () => {
  it("starts sandboxed without WebRTC UDP or prefetch, opens a headless 1024×768 context with service workers blocked, and routes on the context", async () => {
    const fake = fakePlaywright();
    await chromeBrowser(START, { launch: fake.launch, lookup });

    expect(fake.launch).toHaveBeenCalledWith({
      headless: true,
      chromiumSandbox: true,
      args: expect.arrayContaining([
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--dns-prefetch-disable",
      ]),
    });
    expect(fake.context.options).toMatchObject({
      viewport: { width: 1024, height: 768 },
      serviceWorkers: "block",
    });
    expect(VIEWPORT).toEqual({ width: 1024, height: 768 });
    expect(fake.context.route).toHaveBeenCalledWith(
      "**/*",
      expect.any(Function),
    );
    expect(fake.context.routeWebSocket).toHaveBeenCalled();
    // The page itself has no route of its own: there is none to forget on a popup.
    expect("route" in fake.pages[0]!).toBe(false);
  });

  it("blocks every request out of bounds, from any page, and lets the rest through", async () => {
    const fake = fakePlaywright();
    const blocked: string[] = [];
    await chromeBrowser(START, {
      launch: fake.launch,
      lookup,
      onBlocked: (url) => blocked.push(url),
    });

    // An embedded image, a click's navigation or a popup: all one route.
    await expect(
      fake.request("http://127.0.0.1:8080/secret.png"),
    ).resolves.toEqual({ aborted: "blockedbyclient" });
    await expect(fake.request("http://192.168.1.1/")).resolves.toEqual({
      aborted: "blockedbyclient",
    });
    await expect(
      fake.request("https://cdn.example.org/app.js"),
    ).resolves.toEqual({ fetched: { maxRedirects: 0 }, fulfilled: true });
    expect(blocked).toEqual([
      "http://127.0.0.1:8080/secret.png",
      "http://192.168.1.1/",
    ]);
  });

  it("checks where a redirect goes before the browser follows it", async () => {
    const fake = fakePlaywright();
    await chromeBrowser(START, { launch: fake.launch, lookup });

    await expect(
      fake.request("https://www.example.com/go", {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      }),
    ).resolves.toMatchObject({ aborted: "blockedbyclient" });
    await expect(
      fake.request("https://www.example.com/old", {
        status: 301,
        headers: { location: "/new" },
      }),
    ).resolves.toMatchObject({ fulfilled: true });
  });

  it("closes a WebSocket out of bounds and connects the rest", async () => {
    const fake = fakePlaywright();
    await chromeBrowser(START, { launch: fake.launch, lookup });
    await expect(
      fake.socket("ws://127.0.0.1:9222/devtools"),
    ).resolves.toMatchObject({
      closed: { code: 1008, reason: "Out of bounds" },
    });
    await expect(fake.socket("wss://www.example.com/live")).resolves.toEqual({
      connected: true,
    });
  });

  it("fails a goto out of bounds before loading it, saying it was blocked", async () => {
    const fake = fakePlaywright();
    const browser = await chromeBrowser(START, { launch: fake.launch, lookup });

    const error = await browser
      .goto("http://127.0.0.1/")
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BrowserError);
    expect((error as Error).message).toMatch(
      /^Blocked http:\/\/127\.0\.0\.1\/: .*private or local address/,
    );
    await expect(browser.goto("file:///etc/passwd")).rejects.toThrow(
      /^Blocked file:\/\/\/etc\/passwd/,
    );
    expect(fake.pages[0]!.goto).not.toHaveBeenCalled();

    await browser.goto(START);
    expect(browser.url()).toBe(START);
  });

  it("dismisses every dialog as it appears, on the first page and on popups", async () => {
    const fake = fakePlaywright();
    await chromeBrowser(START, { launch: fake.launch, lookup });
    const dismissed: string[] = [];
    const dialog = (name: string) => ({
      dismiss: async () => {
        dismissed.push(name);
      },
    });

    fake.pages[0]!.emit("dialog", dialog("alert"));
    fake.popup().emit("dialog", dialog("confirm"));
    await Promise.resolve();
    expect(dismissed).toEqual(["alert", "confirm"]);
  });

  it("acts on the page on screen: a popup until it closes, then the page before", async () => {
    const fake = fakePlaywright();
    const browser = await chromeBrowser(START, { launch: fake.launch, lookup });

    await browser.click(512, 384);
    const popup = fake.popup();
    await browser.type("acme");
    await browser.press("Enter");
    await browser.scroll(0, 600);
    await browser.wait(60_000);
    popup.close();
    await browser.click(10, 20);
    expect(await browser.screenshot()).toEqual(
      new Uint8Array([137, 80, 78, 71]),
    );

    expect(fake.calls).toEqual([
      "page0.click 512,384",
      "popup1.type acme",
      "popup1.press Enter",
      "popup1.wheel 0,600",
      `popup1.wait ${MAX_WAIT_MS}`,
      "page0.click 10,20",
    ]);
  });

  it("closes once, and fails every call after", async () => {
    const fake = fakePlaywright();
    const browser = await chromeBrowser(START, { launch: fake.launch, lookup });
    await browser.close();
    await browser.close();
    expect(fake.calls).toEqual(["context.close", "browser.close"]);
    expect(() => browser.url()).toThrow("The browser is closed.");
    await expect(browser.goto(START)).rejects.toThrow("The browser is closed.");
  });
});
