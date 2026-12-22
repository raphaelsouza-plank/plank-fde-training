import "server-only";

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { chromium, type Browser } from "playwright-core";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the CLIs.
import {
  EVAL_DIR,
  pageOf,
  renderAs,
  type DocumentResult,
  type Expected,
} from "./extract-eval.ts";
import type { Source } from "./extract.ts";

/**
 * The extraction eval's documents as a model sees them, and their score, shared by
 * `pnpm extract:eval` and `pnpm routes`.
 */

/** Chrome couldn't draw a document. */
export class RenderError extends Error {
  override name = "RenderError";
}

/** The Chrome installed on this machine, or Playwright's own Chromium when it is missing. */
export async function launchBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({ channel: "chrome" });
  } catch {
    return chromium.launch();
  }
}

/** A document drawn by Chrome: a PDF for an invoice, a full-page PNG otherwise. */
export async function render(
  browser: Browser,
  document: Expected,
): Promise<Source> {
  const text = await readFile(join(EVAL_DIR, document.file), "utf8");
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.setContent(pageOf(document.file, text));
    if (renderAs(document.kind) === "pdf") {
      const data = new Uint8Array(await page.pdf({ format: "A4" }));
      return { kind: "file", data, mediaType: "application/pdf" };
    }
    const data = new Uint8Array(
      await page.screenshot({ type: "png", fullPage: true }),
    );
    return { kind: "file", data, mediaType: "image/png" };
  } catch (error) {
    throw new RenderError(
      `render: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await page.close();
  }
}

/**
 * A document's score from 0 to 1: the share of its expected fields that came out right,
 * or 0 when it was classified as another kind, since the wrong kind means the wrong
 * schema in the pipeline.
 */
export function documentScore(result: DocumentResult): number {
  if (result.classified !== result.kind || result.fields.length === 0) return 0;
  return (
    result.fields.filter((field) => field.right).length / result.fields.length
  );
}
