/**
 * A document's record in the terminal: `pnpm extract <file or url> [--as invoice|email|letter|job|contract] [--file]`.
 *
 * Reads a file or a public web page as route does: a PDF as its pages' text, or whole
 * when it is a scan; an image whole; HTML and anything else as text. --file sends a PDF
 * whole whatever its text, to compare the two paths on one document. claude-haiku-5-5
 * fills in the document model's schema for its kind; without --as it first classifies
 * the document (one more call). Prints the kind, the path, the record as JSON, the
 * confidence in each field and the fields to check, those under 0.8. Each call spends
 * ANTHROPIC_API_KEY credit, and a PDF or an image sent whole is billed by the token.
 */
import { statSync } from "node:fs";
import { basename } from "node:path";
import { stderr, stdout } from "node:process";

import { z } from "zod";

import { terminalText } from "../src/lib/chat-commands.ts";
import { config } from "../src/lib/config.ts";
import {
  documentSchemas,
  type DocumentKind,
} from "../src/lib/document-model.ts";
import {
  classify,
  extract,
  ExtractError,
  fromPath,
  KIND_NAMES,
  PATH_LABELS,
  route,
  type Source,
} from "../src/lib/extract.ts";
import { ReadPageError } from "../src/lib/web.ts";
import { modelFor, modelIdFor } from "../src/lib/routing.ts";

const EXTRACT_MODEL = modelIdFor("extract");

const USAGE =
  "Usage: pnpm extract <file or url> [--as invoice|email|letter|job|contract] [--file]\n";

/** A regular file, not a directory: `fromPath` can only read a file. */
const isFile = (path: string) =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

const ArgsSchema = z.object({
  target: z
    .string()
    .min(1, "Give a file or a URL.")
    .refine((target) => /^https?:\/\//i.test(target) || isFile(target), {
      error: (issue) =>
        `${String(issue.input)} isn't a file, and it isn't an http(s) URL.`,
    }),
  rest: z.array(z.string()).max(0, "Give one file or URL, no more."),
  as: z
    .enum(Object.keys(KIND_NAMES) as [string, ...string[]], {
      error: "Use --as invoice, email, letter, job or contract.",
    })
    .optional(),
});

const args = process.argv.slice(2);
const asAt = args.indexOf("--as");
const [first = "", ...rest] = args.filter(
  (arg, index) => !arg.startsWith("--") && (asAt === -1 || index !== asAt + 1),
);
const parsed = ArgsSchema.safeParse({
  target: first,
  rest,
  as: asAt === -1 ? undefined : (args[asAt + 1] ?? ""),
});
if (!parsed.success) {
  stderr.write(
    `${USAGE}${parsed.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`).join("\n")}\n`,
  );
  process.exit(1);
}
if (!config.anthropicApiKey) {
  stderr.write("pnpm extract needs ANTHROPIC_API_KEY in .env.local.\n");
  process.exit(1);
}

const { target, as } = parsed.data;
const isUrl = /^https?:\/\//i.test(target);
// The model's words reach the terminal: cleaned like a chat reply.
const clean = (text: string) => terminalText()(text);
const model = modelFor("extract");

try {
  const source: Source = isUrl
    ? { kind: "url", url: target }
    : await fromPath(target);
  // Read once: a page is fetched here, and both calls get the same parts.
  const { path, parts } = await route(source, {
    file: args.includes("--file"),
  });
  let kind: DocumentKind;
  let how: string;
  if (as) {
    kind = KIND_NAMES[as]!;
    how = "given";
  } else {
    kind = await classify(parts, model);
    how = "classified";
  }
  const result = await extract(parts, documentSchemas[kind], model);

  stdout.write(
    `${isUrl ? target : basename(target)}: ${kind} (${how}), ${PATH_LABELS[path]}, on ${EXTRACT_MODEL}, ${result.attempts} attempt${result.attempts === 1 ? "" : "s"}.\n\n`,
  );
  stdout.write(`${clean(JSON.stringify(result.data, null, 2))}\n\n`);
  stdout.write("Confidence:\n");
  const width = Math.max(
    ...Object.keys(documentSchemas[kind].shape).map((field) => field.length),
  );
  for (const field of Object.keys(documentSchemas[kind].shape)) {
    const score = result.confidence[field];
    stdout.write(
      `  ${field.padEnd(width)}  ${score === undefined ? "none" : score.toFixed(2)}\n`,
    );
  }
  stdout.write(
    `\nTo check: ${result.review.length === 0 ? "nothing" : result.review.join(", ")}\n`,
  );
} catch (error) {
  if (!(error instanceof ExtractError || error instanceof ReadPageError)) {
    throw error;
  }
  stderr.write(`${error.message}\n`);
  process.exit(1);
}
