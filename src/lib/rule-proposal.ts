import "server-only";

import { appendFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { generateText, type LanguageModel, type ModelMessage } from "ai";
import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the CLI.
import { customer, readContentFile, readCustomerFile } from "./customer.ts";
import { query } from "./db.ts";
import { InvoiceSchema } from "./document-model.ts";
import { GRAMMAR, printRules, readRules } from "./rule-language.ts";
import {
  applyRules,
  parseCustomerRules,
  type Applied,
  type RecordKind,
  type Rule,
  type RuleInput,
} from "./rules.ts";
import type { Contact, NewTicket } from "./unified.ts";

/**
 * Rules the model proposes: a person writes one sentence ("route dental claims to
 * billing"), the model on the `generate` route writes it as one rule in the rule
 * language, `dryRun` shows what it would change on the stored records, and `approve`
 * appends it to the served customer's rules file. The model's reply is read by the rule
 * language and checked by the rules schema before anything uses it, never patched up: a
 * reply that fails goes back to the model once with the error, and a second failure is
 * refused. Run from the terminal by `pnpm rule` (`cli/rule.ts`).
 */

/** The tenant a proposal's model calls are traced under. */
export const PROPOSAL_TENANT = "rules";

/** Model calls one proposal may make: the first answer and one correction. */
export const PROPOSAL_ATTEMPTS = 2;

/** Output tokens one answer may take: one rule is a few lines. */
const PROPOSAL_MAX_OUTPUT_TOKENS = 1_000;

/** Stored records of its kind a dry run applies the rule to, the newest first. */
const DRY_RUN_LIMIT = 100;

/** The fields a rule may name on each kind of record, as the rules see them when stored. */
const FIELDS: Record<RecordKind, readonly string[]> = {
  ticket: [
    "title",
    "body",
    "state",
    "assignee",
    "labels",
    "team",
    "priority",
  ] satisfies (keyof NewTicket)[],
  contact: ["name", "email", "phone", "company"] satisfies (keyof Contact)[],
  invoice: Object.keys(InvoiceSchema.shape),
};

/** A model's answer the rule language or the rules schema refused, with why. */
export class RefusedRule extends Error {}

/** A proposed rule, checked, and the text `approve` appends: the rule as the language prints it. */
export type Proposal = { rule: Rule; text: string };

/** The instructions: the grammar, the fields, the teams and the rules there are now. */
function instructions(): string {
  const product = readContentFile("content/rules.rules");
  const own = readCustomerFile(".rules");
  const fields = Object.entries(FIELDS)
    .map(([kind, names]) => `- ${kind}: ${names.join(", ")}`)
    .join("\n");
  return [
    `You write one rule for ${customer.name}'s rules file, in the rule language whose grammar (Ohm) is below. Answer with the rule only: no explanation, no code fence.`,
    `A rule's id is lowercase letters, digits and dashes, starting with a letter, and not one an existing rule has. A pattern is a regular expression, matched with case ignored. A routing rule sets team only when the team is missing, as the existing ones do.`,
    `<grammar>\n${GRAMMAR.trim()}\n</grammar>`,
    `The fields each kind of record has:\n${fields}`,
    `The teams: ${customer.teams.map((team) => team.id).join(", ")}.`,
    `The rules there are now, in the order they run (the product's, then ${customer.name}'s):\n<rules>\n${product.text.trim()}\n\n${own.text.trim()}\n</rules>`,
  ].join("\n\n");
}

/**
 * The served customer's rules file with `rule` (one rule's text) appended, as it is read
 * now: what to append, and the rules the file would then hold, or the schema's refusal
 * of the whole (an id already taken, an unknown team, a pattern that isn't one).
 */
function withRule(rule: string) {
  const own = readCustomerFile(".rules");
  const gap = own.text === "" ? "" : own.text.endsWith("\n") ? "\n" : "\n\n";
  const added = `${gap}${rule}`;
  return {
    file: own.file,
    added,
    rules: parseCustomerRules(own.text + added, own.file),
  };
}

/**
 * Reads a model's answer as one new rule for the served customer, or throws a
 * RefusedRule saying why: the text isn't the language (with the line and column), it
 * holds other than one rule, or the customer's rules file with it appended doesn't load.
 */
export function checkProposal(answer: string): Proposal {
  try {
    const read = readRules(answer, "The proposed rule").rules as RuleInput[];
    if (read.length !== 1) {
      throw new Error(
        `The answer holds ${read.length} rules; write exactly one.`,
      );
    }
    const text = printRules(read);
    return { rule: withRule(text).rules.at(-1)!, text };
  } catch (error) {
    throw new RefusedRule((error as Error).message);
  }
}

/**
 * Asks `model` to write `sentence` as one rule, and checks the answer
 * (`checkProposal`). A refused answer goes back with the error for one correction; a
 * second refusal throws, with both errors. A failed model call throws as it is, never
 * retried here.
 */
export async function proposeRule(
  sentence: string,
  model: LanguageModel,
): Promise<Proposal> {
  const system = instructions();
  const messages: ModelMessage[] = [{ role: "user", content: sentence }];
  const errors: string[] = [];
  for (let attempt = 1; attempt <= PROPOSAL_ATTEMPTS; attempt++) {
    const { text } = await generateText({
      model,
      system,
      messages,
      maxOutputTokens: PROPOSAL_MAX_OUTPUT_TOKENS,
    });
    try {
      return checkProposal(text);
    } catch (error) {
      if (!(error instanceof RefusedRule)) throw error;
      errors.push(error.message);
      messages.push(
        { role: "assistant", content: text },
        {
          role: "user",
          content: `That rule is refused: ${error.message}\nWrite it again, corrected, and answer with the rule only.`,
        },
      );
    }
  }
  throw new RefusedRule(
    `The model's rule was refused ${PROPOSAL_ATTEMPTS} times: ${errors.join(" Then: ")}`,
  );
}

/** A dry run: how many records of the rule's kind it saw, and the ones it would change. */
export type DryRun = {
  kind: RecordKind;
  seen: number;
  changes: { id: string; applied: Applied[] }[];
};

/** The newest stored records of each kind, as the rules see them: read only. */
const RECORDS: Record<RecordKind, string> = {
  ticket: `SELECT * FROM tickets ORDER BY updated_at DESC LIMIT ${DRY_RUN_LIMIT}`,
  contact: `SELECT * FROM contacts ORDER BY id LIMIT ${DRY_RUN_LIMIT}`,
  invoice: `SELECT id, data FROM documents WHERE type = 'invoice' ORDER BY created_at DESC, seq DESC LIMIT ${DRY_RUN_LIMIT}`,
};

/**
 * Applies `rule` alone to up to DRY_RUN_LIMIT stored records of its kind, the newest
 * first, and lists each one it would change and how. It only reads: nothing is stored.
 */
export async function dryRun(rule: Rule): Promise<DryRun> {
  const rows = await query<Record<string, unknown>>(RECORDS[rule.on]);
  const changes = rows.flatMap((row) => {
    const record =
      rule.on === "invoice" ? (row.data as Record<string, unknown>) : row;
    const { applied } = applyRules(rule.on, record, [rule]);
    return applied.length ? [{ id: String(row.id), applied }] : [];
  });
  return { kind: rule.on, seen: rows.length, changes };
}

/**
 * Appends `proposal` to the served customer's rules file, after checking the file as it
 * will be (its rules as they are now, then the new one) so it still loads: on any
 * refusal nothing is written. Returns the file's path and how many rules it then has.
 */
export function approve(proposal: Proposal): { file: string; count: number } {
  const { file, added, rules } = withRule(proposal.text);
  appendFileSync(path.join(process.cwd(), file), added);
  return { file, count: rules.length };
}

/** The longest sentence `pnpm rule` sends the model. */
const SENTENCE_LENGTH = 500;

const OptionsSchema = z.object({
  sentence: z
    .string()
    .trim()
    .min(1, 'Describe the rule in one sentence: pnpm rule "<sentence>".')
    .max(
      SENTENCE_LENGTH,
      `The sentence is over ${SENTENCE_LENGTH} characters.`,
    ),
  approve: z.boolean(),
});

/** `pnpm rule "<sentence>" [--approve]`'s arguments, or an error saying every mistake. */
export function ruleOptions(args: string[]): z.infer<typeof OptionsSchema> {
  const { values, positionals } = parseArgs({
    args,
    options: { approve: { type: "boolean", default: false } },
    allowPositionals: true,
  });
  if (positionals.length > 1) {
    throw new Error(
      'Give the sentence in one pair of quotes: pnpm rule "<sentence>".',
    );
  }
  const parsed = OptionsSchema.safeParse({
    sentence: positionals[0] ?? "",
    approve: values.approve,
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((i) => i.message).join("\n"));
  }
  return parsed.data;
}

/** One change as the terminal shows it: `team: null → "billing"`. */
const change = ({ field, from, to }: Applied) =>
  `${field}: ${JSON.stringify(from ?? null)} → ${JSON.stringify(to)}`;

/** A dry run as the terminal shows it: the count, then each record and its changes. */
export function formatDryRun({ kind, seen, changes }: DryRun): string {
  const head = `Dry run on the ${seen} newest stored ${kind}(s): ${changes.length} would change.`;
  return [
    head,
    ...changes.map(
      ({ id, applied }) => `- ${id}: ${applied.map(change).join("; ")}`,
    ),
  ].join("\n");
}
