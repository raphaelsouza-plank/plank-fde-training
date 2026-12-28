import { z } from "zod";

import data from "../../content/customer.json" with { type: "json" };
import { SECTIONS } from "./sections.ts";

/**
 * The customer WorkBot is set up for, read from `content/customer.json`: everything that
 * varies from one company to the next (its name, its teams and what is filed to each,
 * where each kind of document goes, who owns its documents, which sections customers may
 * read). It is parsed once as the module loads, and an invalid file throws there, so
 * WorkBot never runs on a customer it can't read. The JSON is bundled into the browser
 * too, so it holds nothing secret, and this module imports nothing of the server's.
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

/** Parses a customer, or throws an error that lists every mistake in it. */
export function parseCustomer(input: unknown): Customer {
  const result = CustomerSchema.safeParse(input);
  if (!result.success) {
    throw new Error(
      `content/customer.json is invalid:\n${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}

/** The customer this deployment serves. */
export const customer = parseCustomer(data);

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
