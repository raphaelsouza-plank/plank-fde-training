/**
 * Scrapes suppliers from a web page: `pnpm scrape <url> [--pages n]`.
 *
 * Reads the page (and, with --pages, the pages its next links lead to) and prints every
 * supplier it states as JSON: name, hours, services, prices and contact, each copied as
 * the page writes it, and null for what a page doesn't state. Each page read prints,
 * dimmed, to stderr. The extraction runs on claude-haiku-5-5 with ANTHROPIC_API_KEY, one
 * call per page, which spends that key's credit.
 *
 * It names itself (User-Agent WorkBot-Scraper/1.0), skips what the site's robots.txt
 * disallows and waits between pages. Before scraping a site you don't own, read its terms
 * of use too. A page that draws its content with JavaScript gives little or nothing: that
 * content isn't in the HTML this reads.
 */
import { stderr, stdout } from "node:process";
import { parseArgs } from "node:util";

import { createAnthropic } from "@ai-sdk/anthropic";
import { z } from "zod";

import { config } from "../src/lib/config.ts";
import {
  scrape,
  SCRAPE_TEXT_LIMIT,
  SupplierSchema,
} from "../src/lib/scrape.ts";
import { ReadPageError } from "../src/lib/web.ts";

/** The model that extracts: the small one, as for other side jobs. */
const SCRAPE_MODEL = "claude-haiku-5-5";
/** Pages one run may read at most, so a typo can't run up a long bill. */
const MAX_PAGES = 20;

const DIM = "\u001b[2m";
const UNDIM = "\u001b[22m";
const USAGE = "Usage: pnpm scrape <url> [--pages n]\n";

const ArgsSchema = z.object({
  url: z.url({ protocol: /^https?$/ }),
  pages: z.coerce.number().int().min(1).max(MAX_PAGES).default(1),
});

/** Prints the usage and why the arguments were refused, then exits 1. */
function usage(why: string): never {
  stderr.write(`${USAGE}  ${why}\n`);
  process.exit(1);
}

/** The arguments as given: strict, so an unknown option or a --pages with no value throws. */
function readArgs() {
  try {
    return parseArgs({
      options: { pages: { type: "string" } },
      allowPositionals: true,
    });
  } catch (error) {
    return usage(error instanceof Error ? error.message : String(error));
  }
}

const args = readArgs();
if (args.positionals.length !== 1) {
  usage(`url: expected one, got ${args.positionals.length}`);
}
const parsed = ArgsSchema.safeParse({
  url: args.positionals[0],
  pages: args.values.pages,
});
if (!parsed.success) {
  usage(
    parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("\n  "),
  );
}
if (!config.anthropicApiKey) {
  stderr.write("pnpm scrape needs ANTHROPIC_API_KEY in .env.local.\n");
  process.exit(1);
}

const model = createAnthropic({ apiKey: config.anthropicApiKey })(SCRAPE_MODEL);
try {
  const suppliers = await scrape(parsed.data.url, SupplierSchema, model, {
    pages: parsed.data.pages,
    onPage: (page) => {
      stderr.write(
        `${DIM}Read ${page.url}: ${page.items} record${page.items === 1 ? "" : "s"}, ${page.cached ? "from the cache" : `${page.characters.toLocaleString("en-US")} characters to the model`}${UNDIM}\n`,
      );
      // Records past the cut were never read: say so, rather than look complete.
      if (page.cut) {
        stderr.write(
          `Warning: only the start of ${page.url} was read (its first ${SCRAPE_TEXT_LIMIT.toLocaleString("en-US")} characters, or less for a very large page), so suppliers further down were skipped.\n`,
        );
      }
    },
  });
  stdout.write(`${JSON.stringify(suppliers, null, 2)}\n`);
} catch (error) {
  if (!(error instanceof ReadPageError)) throw error;
  stderr.write(`${error.message}\n`);
  process.exit(1);
}
