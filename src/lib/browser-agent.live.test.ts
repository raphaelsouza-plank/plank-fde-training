/**
 * The real browser against its bounds, run only by `pnpm test:live` (only these: `pnpm
 * test:live -t browser`). No paid API: it starts the Chrome installed on this machine, or
 * Playwright's Chromium (`pnpm exec playwright-core install chromium`), and two small
 * servers on 127.0.0.1. One plays the start site; the other plays something private on
 * this machine, which must never be reached: by a goto, an embedded image, a click, a
 * redirect or a popup.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BrowserError, chromeBrowser } from "./browser-agent";

function listen(server: Server): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );
}

/** Something private on this machine: every request it gets is a leak. */
const leaks: string[] = [];
const secret = createServer((request, response) => {
  leaks.push(request.url ?? "");
  response.end("SECRET");
});
let secretUrl = "";

/** The start site, whose pages try every way out to the secret server. */
const site = createServer((request, response) => {
  const html = (body: string) => {
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html><title>Portal</title>${body}`);
  };
  switch (request.url) {
    case "/":
      return html(
        `<h1>Portal</h1><img src="${secretUrl}/image.png">` +
          `<a href="${secretUrl}/clicked" style="display:block;width:1024px;height:300px">Open</a>` +
          `<script>alert("one dialog");confirm("another")</script>`,
      );
    case "/go":
      response.writeHead(302, { location: `${secretUrl}/redirected` });
      return response.end();
    case "/popup":
      // A link that opens a new window: Chrome only lets a click open one.
      return html(
        `<a href="${secretUrl}/popup" target="_blank" style="display:block;width:1024px;height:300px">New window</a>`,
      );
    default:
      response.statusCode = 404;
      return response.end();
  }
});
let siteUrl = "";

beforeAll(async () => {
  secretUrl = await listen(secret);
  siteUrl = await listen(site);
});

afterAll(() => {
  secret.close();
  site.close();
});

/** A PNG's width and height, from its header. */
function pngSize(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

describe("browser bounds", () => {
  it("blocks a goto to 127.0.0.1 from a public start site", async () => {
    const blocked: string[] = [];
    const browser = await chromeBrowser("https://www.example.com/", {
      onBlocked: (url) => blocked.push(url),
    });
    try {
      const error = await browser
        .goto(`${secretUrl}/admin`)
        .catch((caught: unknown) => caught);
      console.info(`browser: ${(error as Error).message}`);
      expect(error).toBeInstanceOf(BrowserError);
      expect((error as Error).message).toMatch(
        /^Blocked http:\/\/127\.0\.0\.1:\d+\/admin/,
      );
      expect(blocked).toEqual([`${secretUrl}/admin`]);
    } finally {
      await browser.close();
    }
    expect(leaks).toEqual([]);
  });

  it("keeps an image, a click, a redirect and a popup from reaching this machine, and dismisses dialogs", async () => {
    const blocked: string[] = [];
    const browser = await chromeBrowser(`${siteUrl}/`, {
      onBlocked: (url) => blocked.push(url),
    });
    try {
      // The start site loads, its alert and confirm are dismissed, its image is blocked.
      await browser.goto(`${siteUrl}/`);
      expect(pngSize(await browser.screenshot())).toEqual({
        width: 1024,
        height: 768,
      });
      // A click on the link: its navigation is blocked.
      await browser.click(512, 200);
      await browser.wait(1_000);
      // A redirect to the secret server: the goto fails, saying why.
      await expect(browser.goto(`${siteUrl}/go`)).rejects.toThrow(
        /^Blocked .*\/go: it redirected to http:\/\/127\.0\.0\.1:\d+\/redirected/,
      );
      // A popup to the secret server: blocked like the rest.
      await browser.goto(`${siteUrl}/popup`);
      await browser.click(512, 100);
      await browser.wait(1_000);
      console.info(`browser blocked: ${JSON.stringify(blocked, null, 2)}`);
    } finally {
      await browser.close();
    }
    expect(leaks).toEqual([]);
    for (const path of ["/image.png", "/clicked", "/redirected", "/popup"]) {
      expect(blocked).toContain(`${secretUrl}${path}`);
    }
  });
});
