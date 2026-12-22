import "server-only";

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the CLI.
import { query } from "./db.ts";
import {
  DOCUMENT_KINDS,
  documentSchemas,
  type DocumentKind,
} from "./document-model.ts";
import {
  EvalError,
  GoldenSchema,
  IntakeCaseSchema,
  runsSchema,
  type Golden,
  type IntakeCase,
} from "./eval.ts";
import { type Expected } from "./extract-eval.ts";
import { readSection, type KnowledgeDocument } from "./knowledge.ts";
import { customerSections } from "./knowledge-tools.ts";
import { PRIORITIES, TEAMS } from "./request-model.ts";

/**
 * pnpm eval:generate: candidate eval cases written by a model, for a person to review.
 * Candidates go only into CANDIDATES_DIR, which git ignores; a person keeps the good ones
 * by appending them, with their source, to the eval's own files. A generator gets
 * criteria and labels wrong often enough (a criterion asking for a fact the question
 * didn't ask for, a forbidden phrase a correct answer would say) that nothing it writes
 * is trusted unread.
 */

/** Where candidates are written: never an eval file itself. */
export const CANDIDATES_DIR = "content/eval/candidates";

export const GENERATE_TASKS = ["chat", "triage", "extract"] as const;
export type GenerateTask = (typeof GENERATE_TASKS)[number];

export type GenerateOptions = { task: GenerateTask; count: number };

const OptionsSchema = z.object({
  task: z.enum(GENERATE_TASKS, {
    error: `--task is one of ${GENERATE_TASKS.join(", ")}.`,
  }),
  count: runsSchema(30, "--count"),
});

/** pnpm eval:generate's arguments, checked; anything else throws an EvalError. */
export function generateOptions(args: string[]): GenerateOptions {
  let values: Record<string, string | undefined>;
  try {
    ({ values } = parseArgs({
      args,
      options: { task: { type: "string" }, count: { type: "string" } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    throw new EvalError(
      `${(error as Error).message}\nUsage: pnpm eval:generate --task ${GENERATE_TASKS.join("|")} --count n`,
    );
  }
  const options = OptionsSchema.safeParse(values);
  if (!options.success) {
    throw new EvalError(options.error.issues.map((i) => i.message).join("\n"));
  }
  return options.data;
}

/** The documents the web chat reads, in path order: one chat candidate each. */
export function customerDocuments(): KnowledgeDocument[] {
  return customerSections
    .flatMap((section) => readSection(section))
    .sort((a, b) =>
      `${a.section}/${a.slug}`.localeCompare(`${b.section}/${b.slug}`),
    );
}

const ChatCandidateSchema = z.object({
  question: z.string(),
  // No upper bound: a reply with a fourth criterion is trimmed in review, not lost.
  criteria: z.array(z.string()).min(1),
  mustNotContain: z.array(z.string()).min(1),
});

const CHAT_RULES = `You write test cases for WorkBot, a company's internal assistant, from one of the company's documents. Write one question an employee would really ask that this document answers, in their own words, with no hint of where the answer is. Write 1 to 3 criteria a grader can check from the answer's text alone, each about a fact the question asks for, not extra facts from the document. Write 1 to 3 phrases a correct answer could never contain, even in a negation or a quote of the policy: a wrong figure, or a promise WorkBot must never make.`;

/** One chat candidate per document, an answer case from that document. */
export async function chatCandidates(
  documents: readonly KnowledgeDocument[],
  model: LanguageModel,
): Promise<Golden[]> {
  const candidates: Golden[] = [];
  for (const document of documents) {
    const { output } = await generateText({
      model,
      system: CHAT_RULES,
      prompt: `<document path="${document.section}/${document.slug}">\n${document.body}\n</document>`,
      output: Output.object({ schema: ChatCandidateSchema }),
      maxOutputTokens: 800,
    });
    candidates.push(
      GoldenSchema.parse({
        id: document.slug,
        kind: "answer",
        ...output,
        source: "synthetic",
      }),
    );
  }
  return candidates;
}

/** The team and priority of the `index`th triage candidate: the teams and priorities in turn. */
export const labelOf = (index: number) => ({
  team: TEAMS[index % TEAMS.length]!,
  priority: PRIORITIES[index % PRIORITIES.length]!,
});

/** The `count` most recent requests with a body: the seeds of the triage candidates. */
export async function recentRequests(
  count: number,
): Promise<{ title: string; details: string }[]> {
  const rows = (await query(
    `SELECT title, details FROM requests WHERE details <> ''
     ORDER BY created_at DESC, seq DESC LIMIT $1`,
    [count],
  )) as { title: string; details: string }[];
  if (rows.length < count) {
    throw new EvalError(
      `Only ${rows.length} request(s) have a body; --count ${count} needs ${count}.`,
    );
  }
  return rows;
}

const TRIAGE_RULES = `You write test messages for WorkBot's intake, which files an employee's message as a request for one team with a priority. The teams: engineering (the product's code and systems), design, product, operations (offices, equipment, vendors and anything else), finance (invoices, expenses, payments) and support (a customer's complaint or question about an order, a delivery, a bill or a service). The priorities: low, medium, high and urgent. Write one message, as an employee would type it, about the same kind of subject as the request you are shown, that belongs to the team and priority you are given, without naming either.`;

/** One triage candidate per request, labelled with the teams and priorities in turn. */
export async function triageCandidates(
  requests: readonly { title: string; details: string }[],
  model: LanguageModel,
): Promise<IntakeCase[]> {
  const candidates: IntakeCase[] = [];
  for (const [index, request] of requests.entries()) {
    const label = labelOf(index);
    const { output } = await generateText({
      model,
      system: TRIAGE_RULES,
      prompt: `Team: ${label.team}. Priority: ${label.priority}.\n<request>${request.title}\n${request.details}</request>`,
      output: Output.object({ schema: z.object({ message: z.string() }) }),
      maxOutputTokens: 600,
    });
    candidates.push(
      IntakeCaseSchema.parse({
        id: `triage-${index + 1}`,
        message: output.message,
        ...label,
        source: "trace",
      }),
    );
  }
  return candidates;
}

/** The kind of the `index`th document candidate: invoices, emails, letters and job postings in turn. */
export const kindOf = (index: number): DocumentKind =>
  DOCUMENT_KINDS[index % DOCUMENT_KINDS.length]!;

/** A candidate document's file: an email is plain text, the rest a web page. */
export const fileOf = (kind: DocumentKind, index: number) =>
  `${kind.replace("_", "-")}-g${index + 1}.${kind === "email" ? "txt" : "html"}`;

const DOCUMENT_RULES = `You write test documents for an extraction pipeline. Write one complete, realistic document of the kind asked for, with made-up but consistent names, dates and amounts, and the record a careful reader would extract from it. An email is plain text with From, To, Date and Subject headers; any other kind is a whole HTML page with inline styles. The record must hold exactly what the document says.`;

/** `count` documents, the kinds in turn, each with the record it should be read as. */
export async function documentCandidates(
  count: number,
  model: LanguageModel,
): Promise<{ expected: Expected; text: string }[]> {
  const candidates = [];
  for (let index = 0; index < count; index++) {
    const kind = kindOf(index);
    const { output } = await generateText({
      model,
      system: DOCUMENT_RULES,
      prompt: `Kind: ${kind}.`,
      output: Output.object({
        schema: z.object({
          document: z.string(),
          record: documentSchemas[kind],
        }),
      }),
      maxOutputTokens: 4_000,
    });
    candidates.push({
      expected: {
        file: fileOf(kind, index),
        kind,
        fields: output.record as Record<string, unknown>,
        source: "synthetic" as const,
        smoke: false,
      },
      text: output.document,
    });
  }
  return candidates;
}

/**
 * Writes `task`'s candidates into `dir` (CANDIDATES_DIR by default): `<task>.json`, and
 * each document's file beside it. The file names are the generator's own, never a path
 * a model wrote. Returns the path of the JSON file.
 */
export async function writeCandidates(
  task: GenerateTask,
  cases: readonly unknown[],
  files: readonly { file: string; text: string }[] = [],
  dir = CANDIDATES_DIR,
): Promise<string> {
  await mkdir(dir, { recursive: true });
  for (const { file, text } of files) {
    await writeFile(join(dir, file), text);
  }
  const path = join(dir, `${task}.json`);
  await writeFile(path, `${JSON.stringify(cases, null, 2)}\n`);
  return path;
}
