import { readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { config } from "./config.ts";
import { SECTIONS } from "./sections.ts";
import { OverridesSchema, parseLevel } from "./settings.ts";

/**
 * The customer this deployment serves, read from `content/customers/<CUSTOMER>.json`:
 * everything that varies from one company to the next (its name, its assistant's name,
 * its teams and what is filed to each, where each kind of document goes, who owns its
 * documents, which sections customers may read, the settings it overrides). It is read
 * and parsed once as the module loads, and a missing or invalid file throws there, so
 * WorkBot never runs on a customer it can't read. CUSTOMER is read when the app starts,
 * and a page prerendered at build carries the build's customer: a tenant is a build.
 * Server only (it reads config); client components get what they show as props.
 */

/** A team's or an owner's id: lowercase letters a to z, such as `finance`. */
const IdSchema = z
  .string()
  .regex(/^[a-z]+$/, "An id is lowercase letters a to z only.");

const TeamSchema = z.strictObject({
  id: IdSchema,
  label: z.string().trim().min(1),
  /** What gets filed to the team: one line per kind of request, for the triage. */
  files: z.array(z.string().trim().min(1)).min(1),
});

const OwnerSchema = z.strictObject({
  id: IdSchema,
  label: z.string().trim().min(1),
  /** What to ask this owner about; an owner without it isn't named in the prompts. */
  answers: z.string().trim().min(1).optional(),
});

/** The team each kind of document is filed to: an email by its intent, then by kind. */
const FilingSchema = z.strictObject({
  invoice: z.string(),
  complaint: z.string(),
  question: z.string(),
  email: z.string(),
  letter: z.string(),
  job_posting: z.string(),
  contract: z.string(),
  /** A document whose record can't be read. */
  other: z.string(),
});

/** Adds an issue for each value that appears more than once, at `path`, its index, then `field`. */
export function unique(
  ids: readonly string[],
  what: string,
  path: (string | number)[],
  ctx: z.RefinementCtx,
  field: string[] = [],
) {
  ids.forEach((id, index) => {
    if (ids.indexOf(id) !== index) {
      ctx.addIssue({
        code: "custom",
        message: `The ${what} "${id}" is named twice.`,
        path: [...path, index, ...field],
      });
    }
  });
}

export const CustomerSchema = z
  .strictObject({
    name: z.string().trim().min(1),
    /** What the customer is, after its name, as the system prompt says it. */
    description: z.string().trim().min(1),
    /** The assistant's name, as the prompts call it. */
    assistant: z.string().trim().min(1),
    teams: z.array(TeamSchema).min(1),
    filing: FilingSchema,
    owners: z.array(OwnerSchema).min(1),
    /** Where the system prompt sends incidents and HR matters, as one sentence. */
    escalation: z.string().trim().min(1),
    /** The knowledge base sections a customer may read in the web chat. */
    readableSections: z.array(z.enum(SECTIONS)).min(1),
    /** The research desk's subjects: a topic must name one of them. */
    remit: z.array(z.string().trim().min(1)).min(1),
    /** The settings it overrides (`src/lib/settings.ts`); none keeps every default. */
    settings: OverridesSchema,
  })
  .superRefine((customer, ctx) => {
    const teams = customer.teams.map((team) => team.id);
    unique(teams, "team", ["teams"], ctx, ["id"]);
    unique(
      customer.owners.map((owner) => owner.id),
      "owner",
      ["owners"],
      ctx,
      ["id"],
    );
    unique(customer.readableSections, "section", ["readableSections"], ctx);
    for (const [kind, team] of Object.entries(customer.filing)) {
      if (!teams.includes(team)) {
        ctx.addIssue({
          code: "custom",
          message: `filing.${kind} names "${team}", which is no team.`,
          path: ["filing", kind],
        });
      }
    }
  });

export type Customer = z.infer<typeof CustomerSchema>;

/** Parses a customer, or throws an error that names `file` and lists every mistake in it. */
export function parseCustomer(
  input: unknown,
  file = "The customer file",
): Customer {
  return parseLevel(CustomerSchema, input, file);
}

/**
 * Reads a file of `content/` as text, from the folder the app runs in (the build ships
 * them, see `next.config.ts`), or throws `missing`, by default a message naming it.
 */
export function readContentFile(
  file: string,
  missing = `${file} can't be read.`,
): { file: string; text: string } {
  try {
    return { file, text: readFileSync(path.join(process.cwd(), file), "utf8") };
  } catch {
    throw new Error(missing);
  }
}

/**
 * Reads the served customer's file `content/customers/<CUSTOMER><suffix>` as text:
 * `.json` for the customer, `.rules` for its rules. Throws with the file's path when it
 * can't be read.
 */
export function readCustomerFile(suffix: ".json" | ".rules") {
  const file = `content/customers/${config.customer}${suffix}`;
  return readContentFile(
    file,
    `CUSTOMER is "${config.customer}", but ${file} can't be read. Each customer needs its file and its rules file in content/customers.`,
  );
}

/** The customer this deployment serves. */
export const customer = (() => {
  const { file, text } = readCustomerFile(".json");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} isn't JSON: ${(error as Error).message}`);
  }
  return parseCustomer(data, file);
})();

/**
 * The owners the customer says what to ask about (`answers`): the system prompt names
 * them as the teams to ask, and they own the policies (`src/lib/policies.ts`).
 */
export const askableOwners = customer.owners.filter((owner) => owner.answers);

/** The ids of a list the schema keeps non-empty, as `z.enum` takes them. */
export function ids(items: readonly { id: string }[]): [string, ...string[]] {
  return items.map((item) => item.id) as [string, ...string[]];
}

/** Each id's label. */
export function labelsOf(
  items: readonly { id: string; label: string }[],
): Record<string, string> {
  return Object.fromEntries(items.map((item) => [item.id, item.label]));
}

/** The triage's routing rules, one `team: what is filed to it` line each. */
export const routingLines = customer.teams.flatMap((team) =>
  team.files.map((line) => `${team.id}: ${line}`),
);

/** Words as a phrase: "a, b and c". */
export function phrase(words: string[]): string {
  return words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** The team ids as a phrase for the prompts: "engineering, design, … and support". */
export const teamList = phrase(customer.teams.map((team) => team.id));
