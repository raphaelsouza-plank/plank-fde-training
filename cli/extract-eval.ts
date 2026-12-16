/**
 * The extraction eval in the terminal: `pnpm extract:eval`.
 *
 * Draws each document in `content/eval/documents` with Chrome (or Playwright's
 * Chromium), an invoice printed to PDF and anything else as a PNG screenshot, then has
 * claude-haiku-5-5 classify it and extract it with its expected kind's schema: 2 calls a
 * document, one after another, 36 for the 18 documents (more if an extraction needs
 * corrections). Prints a Markdown row per document as it finishes, then the kinds right
 * and the fields right with the percentage, and exits 1 when fewer than 90% of the
 * fields are right. It spends ANTHROPIC_API_KEY credit: about $0.01 a run.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stderr, stdout } from "node:process";

import { createAnthropic } from "@ai-sdk/anthropic";
import { chromium, type Browser } from "playwright-core";

import { terminalText } from "../src/lib/chat-commands.ts";
import { config } from "../src/lib/config.ts";
import {
  EVAL_DIR,
  evaluate,
  failed,
  loadExpected,
  pageOf,
  renderAs,
  row,
  summary,
  TABLE_HEADER,
  type DocumentResult,
  type Expected,
} from "../src/lib/extract-eval.ts";
import { type Source } from "../src/lib/extract.ts";

/** The model under test: the small one, as `pnpm extract` uses. */
const EVAL_MODEL = "claude-haiku-5-5";

if (!config.anthropicApiKey) {
  stderr.write("pnpm extract:eval needs ANTHROPIC_API_KEY in .env.local.\n");
  process.exit(1);
}

const model = createAnthropic({ apiKey: config.anthropicApiKey })(EVAL_MODEL);
// Rows hold the model's words: cleaned like a chat reply before they reach the terminal.
const clean = (text: string) => terminalText()(text);

/** Chrome couldn't draw a document. */
class RenderError extends Error {
  override name = "RenderError";
}

/** A document drawn by Chrome: a PDF for an invoice, a full-page PNG otherwise. */
async function render(browser: Browser, document: Expected): Promise<Source> {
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

const documents = await loadExpected();
let browser: Browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
} catch {
  browser = await chromium.launch();
}

const results: DocumentResult[] = [];
try {
  stdout.write(
    `Extraction eval: ${documents.length} documents on ${EVAL_MODEL}.\n\n${TABLE_HEADER}\n`,
  );
  for (const [index, document] of documents.entries()) {
    // A document Chrome can't draw is recorded in its row; the rest still run.
    let result: DocumentResult;
    try {
      result = await evaluate(document, await render(browser, document), model);
    } catch (error) {
      if (!(error instanceof RenderError)) throw error;
      result = failed(document, error.message);
    }
    results.push(result);
    stdout.write(`${clean(row(index + 1, result))}\n`);
  }
} finally {
  await browser.close();
}

const total = summary(results);
stdout.write(`\n${total.text}\n`);
if (!total.passed) process.exit(1);
