/**
 * Each path a document takes to the model, measured: `pnpm formats [--save <dir>]`.
 *
 * Prints the extraction eval's 10 invoices with Chrome (or Playwright's Chromium) as a PDF
 * with a text layer and as a scan, builds the 10 contracts of content/eval/contracts.json
 * as Word files and seeds a 50,000-row export. Then reads each invoice PDF as its text
 * and as the file and each scan as the file, and each contract as its text, on the
 * extract route's model, and asks the export 5 questions on the small and the large
 * model. Prints one Markdown table of each path's score, tokens and dollars, the fields
 * where the text and the file disagree, and each answer. `--save <dir>` first writes
 * every file it built into dir, to upload by hand; without ANTHROPIC_API_KEY it stops
 * there. It runs on DATABASE_URL=memory:// (the script sets it), so nothing reaches the
 * app's database. It spends ANTHROPIC_API_KEY credit: 40 extractions and 10 questions,
 * about 0.08 dollars, at most about 1.20 (each question stops at the agent loop's 0.10).
 */
import { argv, stderr, stdout } from "node:process";
import { parseArgs } from "node:util";

import { terminalText } from "../src/lib/chat-commands.ts";
import { config } from "../src/lib/config.ts";
import { launchBrowser } from "../src/lib/eval-documents.ts";
import { DOCX } from "../src/lib/files.ts";
import {
  askAll,
  build,
  disagreementList,
  disagreements,
  fileSource,
  metered,
  read,
  rowOf,
  save,
  table,
  type DocumentPath,
  type Printer,
  type Row,
} from "../src/lib/formats.ts";
import {
  modelFor,
  modelIdFor,
  modelIdOf,
  modelOf,
} from "../src/lib/routing.ts";
import { readSheet } from "../src/lib/sheets.ts";
import type { Source } from "../src/lib/extract.ts";

let dir: string | undefined;
try {
  dir = parseArgs({
    args: argv.slice(2),
    options: { save: { type: "string" } },
    strict: true,
    allowPositionals: false,
  }).values.save;
} catch {
  stderr.write("Usage: pnpm formats [--save <dir>]\n");
  process.exit(1);
}
// The measurement writes trace rows: never into the app's database.
if (config.databaseUrl !== "memory://") {
  stderr.write(
    "pnpm formats runs on DATABASE_URL=memory://, as its script sets it.\n",
  );
  process.exit(1);
}
if (!config.anthropicApiKey && !dir) {
  stderr.write(
    "pnpm formats needs ANTHROPIC_API_KEY in .env.local to measure.\n",
  );
  process.exit(1);
}

const browser = await launchBrowser();
// Chrome prints the invoice as it is, then a screenshot of it in a page of its own: a PDF
// of one picture, with no text layer, as a scanner makes.
const print: Printer = async (html) => {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.setContent(html);
    const pdf = new Uint8Array(await page.pdf({ format: "A4" }));
    const png = Buffer.from(
      await page.screenshot({ type: "png", fullPage: true }),
    );
    await page.setContent(
      `<!doctype html><html><body style="margin:0"><img style="width:100%" src="data:image/png;base64,${png.toString("base64")}"></body></html>`,
    );
    const scan = new Uint8Array(
      await page.pdf({ format: "A4", printBackground: true }),
    );
    return { pdf, scan };
  } finally {
    await page.close();
  }
};
const built = await build(print).finally(() => browser.close());

if (dir) {
  const names = await save(dir, built).catch((error: unknown) => {
    stderr.write(
      `pnpm formats couldn't save to ${dir}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
  stdout.write(
    `Saved ${names.length} files to ${dir}: ${names.join(", ")}.\n\n`,
  );
}
if (!config.anthropicApiKey) process.exit(0);

const clean = (text: string) => terminalText()(text);
const rows: Row[] = [];

type Document = {
  file: string;
  kind: "invoice" | "contract";
  fields: Record<string, unknown>;
  source: Source;
};

/** Every document of a set read on one path, on its own bill, and its row. */
async function readAll(set: string, path: DocumentPath, documents: Document[]) {
  const { model, bill } = metered(modelFor("extract"));
  const results = [];
  for (const document of documents) {
    results.push(await read(document, document.source, path, model));
  }
  rows.push(rowOf(set, path, modelIdFor("extract"), results, bill));
  return results;
}

const invoices = (kind: "pdf" | "scan"): Document[] =>
  built.invoices.map((invoice) => ({
    file: invoice.file,
    kind: "invoice",
    fields: invoice.fields,
    source: fileSource(invoice[kind], "application/pdf"),
  }));

stdout.write(
  `Measuring ${built.invoices.length} invoices, ${built.contracts.length} contracts and ${built.truths.length} questions.\n\n`,
);
const asText = await readAll("Invoices", "pdf as text", invoices("pdf"));
const asFile = await readAll("Invoices", "pdf as file", invoices("pdf"));
await readAll("Invoices", "scan as file", invoices("scan"));
await readAll(
  "Contracts",
  "word as text",
  built.contracts.map((contract) => ({
    file: contract.file,
    kind: "contract",
    fields: contract.fields,
    source: fileSource(contract.docx, DOCX),
  })),
);

const sheet = await readSheet(built.workbook);
const answers: string[] = [];
for (const route of ["anthropic/small", "anthropic/large"] as const) {
  const id = modelIdOf(route);
  const { model, bill } = metered(modelOf(route));
  const answered = await askAll(sheet, built.truths, model);
  rows.push({
    set: "Export",
    path: "spreadsheet to SQL",
    model: id,
    right: answered.filter((a) => a.right).length,
    of: answered.length,
    bill,
    count: answered.length,
  });
  for (const a of answered) {
    const found = `${a.truth.name ? `${a.truth.name}, ` : ""}${a.truth.figure.toLocaleString("en-US")}`;
    answers.push(
      `- ${id}, ${a.right ? "right" : "WRONG"} (${a.queries} queries; the code found ${found}): ${a.question} ${clean(a.answer ?? "(no answer: a limit stopped it)")}`,
    );
  }
}

stdout.write(
  `${table(rows)}\n\nWhere the text and the file disagree:\n\n${clean(disagreementList(disagreements(asText, asFile)))}\n\nThe answers:\n\n${answers.join("\n")}\n`,
);
process.exit(0);
