import {
  chromium,
  type Browser as PlaywrightBrowser,
  type BrowserContext,
  type Dialog,
  type LaunchOptions,
  type Page,
  type Route,
  type WebSocketRoute,
} from "playwright-core";

// Relative `.ts` imports, not `@/`, so plain Node can load this module.
import { checkUrl, type Lookup } from "./web.ts";

/**
 * A real browser for an agent that sees through screenshots: it goes to pages, clicks,
 * types and scrolls like a person, and reads the screen back as an image.
 *
 * Every page it shows is untrusted. Text on a page can tell the model to visit an address
 * on this machine or the private network, and the next screenshot would show the model
 * whatever is there. So `chromeBrowser(start)` holds every request to `bounds(start)`:
 * the start site, or a public address by the rule `fetchPage` uses. The check sits on the
 * browser context, not on one page, so it covers a goto, a click, a redirect, an embedded
 * image, a popup and a WebSocket alike; service workers, which could answer requests
 * where the check can't see them, are blocked. A blocked load fails like any other: goto
 * throws a BrowserError saying it was blocked, which the agent sees in its history.
 */

/** The viewport, and so every screenshot: 1024 by 768 pixels. */
export const VIEWPORT = { width: 1024, height: 768 } as const;

/** The longest a goto, click or other action may take before it fails. */
export const ACTION_TIMEOUT_MS = 15_000;

/** The longest `wait` may pause: an agent can't stall itself for minutes. */
export const MAX_WAIT_MS = 10_000;

/**
 * How the browser starts: headless, inside Chrome's own sandbox (Playwright turns it off
 * by default), and without the traffic the routes can't see: WebRTC over UDP, which a
 * page could aim at the local network, and the DNS prefetch and preconnects Chrome makes
 * on its own.
 */
export const LAUNCH_OPTIONS: LaunchOptions = {
  headless: true,
  chromiumSandbox: true,
  args: [
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--dns-prefetch-disable",
    "--disable-features=NetworkPrediction,Prerender2",
  ],
};

/** What an agent can do with the browser: 9 methods, nothing more. */
export interface Browser {
  /** Loads an address; throws a BrowserError when it is out of bounds or fails. */
  goto(url: string): Promise<void>;
  /** The visible page as a 1024×768 PNG. */
  screenshot(): Promise<Uint8Array>;
  /** Clicks at a point of the screenshot, in pixels from its top left. */
  click(x: number, y: number): Promise<void>;
  /** Types text into whatever has the focus. */
  type(text: string): Promise<void>;
  /** Presses one key, such as "Enter", "Tab" or "PageDown". */
  press(key: string): Promise<void>;
  /** Scrolls by a number of pixels: down and right are positive. */
  scroll(dx: number, dy: number): Promise<void>;
  /** Waits a number of milliseconds, at most MAX_WAIT_MS, for the page to settle. */
  wait(ms: number): Promise<void>;
  /** The address of the page on screen. */
  url(): string;
  /** Closes the browser; every later call fails. */
  close(): Promise<void>;
}

/** An action the browser couldn't do: a blocked address, a failed load, a closed browser. */
export class BrowserError extends Error {
  override name = "BrowserError";
}

/** Whether an address is in bounds, and why not when it isn't. */
export type Verdict = { allowed: true } | { allowed: false; reason: string };

/** Checks one address against the bounds; never throws. */
export type Bounds = (url: string) => Promise<Verdict>;

/** Addresses the browser makes up itself, which never reach the network. */
const INTERNAL = /^(?:about:blank|data:|blob:)/i;

/**
 * The bounds of a browser that starts at `start`: its own site (the same scheme, host
 * and port), or any http(s) address whose host resolves only to public addresses, the
 * rule `fetchPage` uses. Everything else is out: this machine, the private network,
 * local files and other schemes. When `start` is itself a local file (a fixture), that
 * one file is in bounds, with any query or hash; every other file stays out.
 */
export function bounds(start: string, lookup?: Lookup): Bounds {
  const home = new URL(start).origin;
  // A local file as the start (a test fixture): that one file is in bounds, no other.
  const startFile =
    new URL(start).protocol === "file:" ? new URL(start).pathname : null;
  return async (address) => {
    if (INTERNAL.test(address)) return { allowed: true };
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return { allowed: false, reason: `"${address}" is not a valid address` };
    }
    // A WebSocket is judged as the http(s) address of the same host.
    if (url.protocol === "ws:" || url.protocol === "wss:") {
      url = new URL(
        `http${url.protocol === "wss:" ? "s" : ""}:${address.slice(url.protocol.length)}`,
      );
    }
    if (url.origin === home && url.origin !== "null") return { allowed: true };
    if (startFile && url.protocol === "file:" && url.pathname === startFile) {
      return { allowed: true };
    }
    try {
      await checkUrl(url, lookup);
      return { allowed: true };
    } catch (error) {
      return { allowed: false, reason: (error as Error).message };
    }
  };
}

export type ChromeBrowserOptions = {
  /** Resolves host names for the bounds; tests pass a fake that needs no network. */
  lookup?: Lookup;
  /** Starts the browser; tests pass a fake, the default tries Chrome, then Chromium. */
  launch?: (options: LaunchOptions) => Promise<PlaywrightBrowser>;
  /** Each blocked request, as it is blocked. */
  onBlocked?: (url: string, reason: string) => void;
};

/**
 * Starts the Chrome installed on this machine, or Playwright's own Chromium when Chrome
 * is missing (`pnpm exec playwright-core install chromium` downloads it), headless.
 */
async function launchChrome(
  options: LaunchOptions,
): Promise<PlaywrightBrowser> {
  try {
    return await chromium.launch({ ...options, channel: "chrome" });
  } catch (chromeError) {
    try {
      return await chromium.launch(options);
    } catch {
      throw new BrowserError(
        `No browser to start: Chrome isn't installed (${(chromeError as Error).message.split("\n")[0]}), ` +
          "and neither is Playwright's Chromium. Install Google Chrome, or run " +
          "`pnpm exec playwright-core install chromium`.",
      );
    }
  }
}

/**
 * A Browser on Chrome, held to `bounds(start)`: a headless context at 1024×768 with
 * service workers blocked, every request routed through the bounds (a redirect is
 * fetched without following it, so its target is checked too), WebSockets the same, and
 * every dialog dismissed as it appears, since one left open would block every later
 * action. A popup becomes the page on screen, held to the same bounds.
 */
export async function chromeBrowser(
  start: string,
  options: ChromeBrowserOptions = {},
): Promise<Browser> {
  const allowed = bounds(start, options.lookup);
  /** Why each blocked address was blocked, for the goto that asked for it. */
  const blocked = new Map<string, string>();
  const block = (url: string, reason: string) => {
    blocked.set(url, reason);
    options.onBlocked?.(url, reason);
  };

  const browser = await (options.launch ?? launchChrome)(LAUNCH_OPTIONS);
  let context: BrowserContext;
  try {
    context = await browser.newContext({
      viewport: VIEWPORT,
      serviceWorkers: "block",
      acceptDownloads: false,
    });
  } catch (error) {
    await browser.close();
    throw error;
  }

  // On the context, not the page: popups and every frame of every page go through it.
  await context.route("**/*", async (route: Route) => {
    const url = route.request().url();
    const verdict = await allowed(url);
    if (!verdict.allowed) {
      block(url, verdict.reason);
      return route.abort("blockedbyclient");
    }
    // Only http(s) can redirect; an allowed file or data address loads as it is.
    if (!/^https?:/i.test(url)) return route.continue();
    // Routes don't see redirect hops, so fetch without following, and check the target.
    let response;
    try {
      response = await route.fetch({ maxRedirects: 0 });
    } catch {
      return route.abort("failed");
    }
    const location = response.headers()["location"];
    if (response.status() >= 300 && response.status() < 400 && location) {
      const target = new URL(location, url).toString();
      const next = await allowed(target);
      if (!next.allowed) {
        block(target, next.reason);
        blocked.set(url, `it redirected to ${target}, and ${next.reason}`);
        return route.abort("blockedbyclient");
      }
    }
    return route.fulfill({ response });
  });
  await context.routeWebSocket(
    () => true,
    async (socket: WebSocketRoute) => {
      const verdict = await allowed(socket.url());
      if (!verdict.allowed) {
        block(socket.url(), verdict.reason);
        return socket.close({ code: 1008, reason: "Out of bounds" });
      }
      socket.connectToServer();
    },
  );

  const dismiss = (dialog: Dialog) => {
    dialog.dismiss().catch(() => {});
  };
  let page: Page = await context.newPage();
  page.on("dialog", dismiss);
  page.setDefaultTimeout(ACTION_TIMEOUT_MS);
  // A popup is the new page on screen; closing it goes back to the one before.
  context.on("page", (opened) => {
    opened.on("dialog", dismiss);
    opened.setDefaultTimeout(ACTION_TIMEOUT_MS);
    const previous = page;
    page = opened;
    opened.on("close", () => {
      if (page === opened && !previous.isClosed()) page = previous;
    });
  });

  let closed = false;
  const open = () => {
    if (closed) throw new BrowserError("The browser is closed.");
    return page;
  };

  return {
    async goto(url) {
      const current = open();
      const verdict = await allowed(url);
      if (!verdict.allowed) {
        block(url, verdict.reason);
        throw new BrowserError(`Blocked ${url}: ${verdict.reason}`);
      }
      // A blocked or failed load commits Chrome's error page a moment after goto fails;
      // it is awaited, so it can't land on top of the next goto.
      const errorPage = current
        .waitForEvent("framenavigated", {
          predicate: (frame) =>
            frame === current.mainFrame() &&
            frame.url().startsWith("chrome-error:"),
          timeout: 3_000,
        })
        .catch(() => {});
      try {
        await current.goto(url, { waitUntil: "load" });
      } catch (error) {
        await errorPage;
        const reason = blocked.get(url);
        if (reason) throw new BrowserError(`Blocked ${url}: ${reason}`);
        throw new BrowserError(
          `Couldn't load ${url}: ${(error as Error).message.split("\n")[0]}`,
        );
      }
    },
    async screenshot() {
      return open().screenshot({ type: "png" });
    },
    async click(x, y) {
      await open().mouse.click(x, y);
    },
    async type(text) {
      await open().keyboard.type(text);
    },
    async press(key) {
      await open().keyboard.press(key);
    },
    async scroll(dx, dy) {
      await open().mouse.wheel(dx, dy);
    },
    async wait(ms) {
      await open().waitForTimeout(Math.min(Math.max(ms, 0), MAX_WAIT_MS));
    },
    url() {
      return open().url();
    },
    async close() {
      if (closed) return;
      closed = true;
      await context.close().catch(() => {});
      await browser.close();
    },
  };
}
