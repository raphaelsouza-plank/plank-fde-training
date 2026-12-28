import { z } from "zod";

import data from "../../content/rules.json" with { type: "json" };
import { customer } from "./customer.ts";

/**
 * The rules engine: the plain `when … then …` rules in `content/rules.json` that tidy and
 * route a record (a contact, a request or an invoice) before anyone reads it. The file is
 * parsed once as the module loads, and a mistake in it (a duplicate id, a team the
 * customer doesn't have, a pattern that isn't a regular expression) throws there, so
 * WorkBot never runs on rules it can't trust. `applyRules` never changes the record it is
 * given and lists every change it makes, with the rule that made it.
 */

/** The kinds of record a rule applies to. */
const KindSchema = z.enum(["contact", "request", "invoice"]);
export type RecordKind = z.infer<typeof KindSchema>;

const FieldSchema = z.string().trim().min(1);

/** A pattern that must compile, so a typo fails at load rather than on a record. */
const PatternSchema = z.string().refine((pattern) => {
  try {
    new RegExp(pattern, "i");
    return true;
  } catch {
    return false;
  }
}, "The pattern isn't a regular expression.");

const ConditionSchema = z.discriminatedUnion("type", [
  /** The field is a string that matches the pattern, case ignored. */
  z.strictObject({
    type: z.literal("matches"),
    field: FieldSchema,
    pattern: PatternSchema,
  }),
  /** The field is absent, null or blank. */
  z.strictObject({ type: z.literal("missing"), field: FieldSchema }),
  /** The field is a number greater than the value. */
  z.strictObject({
    type: z.literal("over"),
    field: FieldSchema,
    value: z.number(),
  }),
]);

const ActionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("set"),
    field: FieldSchema,
    value: z.union([z.string(), z.number(), z.boolean()]),
  }),
  /** Rewrites the field's phone number in E.164, when it has 7 or more digits. */
  z.strictObject({ type: z.literal("normalizePhone"), field: FieldSchema }),
  /** Sets `company` from the domain of `email`, unless it is a free mail service. */
  z.strictObject({ type: z.literal("companyFromEmail") }),
  /** Adds `{ team, reason }` to the record's `flags`, for that team to look at. */
  z.strictObject({
    type: z.literal("flag"),
    team: z.string(),
    reason: z.string().trim().min(1),
  }),
]);

const RuleSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z0-9-]+$/, "An id is lowercase letters, digits and dashes."),
  on: KindSchema,
  /** Every condition must hold; none means always. */
  when: z.array(ConditionSchema),
  then: z.array(ActionSchema).min(1),
});

export type Rule = z.infer<typeof RuleSchema>;

export const RulesSchema = z
  .strictObject({ rules: z.array(RuleSchema) })
  .superRefine(({ rules }, ctx) => {
    const teams = customer.teams.map((team) => team.id);
    rules.forEach((rule, index) => {
      if (rules.findIndex((other) => other.id === rule.id) !== index) {
        ctx.addIssue({
          code: "custom",
          message: `The rule "${rule.id}" is named twice.`,
          path: ["rules", index, "id"],
        });
      }
      rule.then.forEach((action, at) => {
        const team =
          action.type === "flag"
            ? action.team
            : action.type === "set" && action.field === "team"
              ? action.value
              : undefined;
        if (team !== undefined && !teams.includes(String(team))) {
          ctx.addIssue({
            code: "custom",
            message: `The rule "${rule.id}" names "${team}", which is no team.`,
            path: ["rules", index, "then", at],
          });
        }
      });
    });
  });

/** Parses a rules file, or throws an error that lists every mistake in it. */
export function parseRules(input: unknown): Rule[] {
  const result = RulesSchema.safeParse(input);
  if (!result.success) {
    throw new Error(
      `content/rules.json is invalid:\n${z.prettifyError(result.error)}`,
    );
  }
  return result.data.rules;
}

/** The rules this deployment runs, in the order they run. */
export const rules = parseRules(data);

/** A record as the rules see it: named fields of any value. */
export type RuleRecord = Record<string, unknown>;

/** One change a rule made: the field, its value before and after. */
export type Applied = {
  rule: string;
  field: string;
  from: unknown;
  to: unknown;
};

/**
 * A phone number in E.164 (`+15551234567`), or null when it has fewer than 7 digits or
 * more than 15. Ten digits are taken as North American (+1); a number written with a
 * leading + or 00 keeps its country code; any other number is taken as already
 * starting with one.
 */
export function normalizePhone(raw: string): string | null {
  const international = /^\s*(\+|00)/.test(raw);
  let digits = raw.replace(/\D/g, "");
  if (international && raw.trim().startsWith("00")) digits = digits.slice(2);
  if (digits.length < 7 || digits.length > 15) return null;
  if (!international && digits.length === 10) return `+1${digits}`;
  return `+${digits}`;
}

/** Free mail services, whose domain names no company. */
const FREE_MAIL = new Set([
  "gmail",
  "googlemail",
  "outlook",
  "hotmail",
  "live",
  "yahoo",
  "icloud",
  "aol",
  "proton",
  "protonmail",
]);

/** Second-level labels under a country code (`acme.co.uk`), which aren't the name. */
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "ac", "edu"]);

/** The company an email's domain names, `jane@acme-supply.co.uk` → `Acme Supply`, or null. */
function companyOf(email: string): string | null {
  const domain = /^[^@\s]+@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(email.trim())?.[1];
  if (!domain) return null;
  const labels = domain.toLowerCase().split(".");
  const name =
    labels.length > 2 && SECOND_LEVEL.has(labels.at(-2)!)
      ? labels.at(-3)!
      : labels.at(-2)!;
  if (FREE_MAIL.has(name)) return null;
  return name
    .split("-")
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

function holds(condition: Rule["when"][number], record: RuleRecord): boolean {
  const value = record[condition.field];
  switch (condition.type) {
    case "matches":
      return (
        typeof value === "string" &&
        new RegExp(condition.pattern, "i").test(value)
      );
    case "missing":
      return value == null || (typeof value === "string" && !value.trim());
    case "over":
      return typeof value === "number" && value > condition.value;
  }
}

/** The field an action writes and the value it would write, or null for no change. */
function effect(
  action: Rule["then"][number],
  record: RuleRecord,
): { field: string; to: unknown } | null {
  switch (action.type) {
    case "set":
      return { field: action.field, to: action.value };
    case "normalizePhone": {
      const value = record[action.field];
      const to = typeof value === "string" ? normalizePhone(value) : null;
      return to === null ? null : { field: action.field, to };
    }
    case "companyFromEmail": {
      const email = record.email;
      const to = typeof email === "string" ? companyOf(email) : null;
      return to === null ? null : { field: "company", to };
    }
    case "flag": {
      const flags = Array.isArray(record.flags) ? record.flags : [];
      return {
        field: "flags",
        to: [...flags, { team: action.team, reason: action.reason }],
      };
    }
  }
}

/**
 * Runs the rules for `on` over a copy of `record`, in file order, each rule seeing the
 * changes of the ones before it (so the first routing rule that matches wins). Returns
 * the new record and every change made, with its rule's id; a value a rule would leave
 * as it was is not a change.
 */
export function applyRules(
  on: RecordKind,
  record: RuleRecord,
  ruleSet: readonly Rule[] = rules,
): { record: RuleRecord; applied: Applied[] } {
  const next: RuleRecord = { ...record };
  const applied: Applied[] = [];
  for (const rule of ruleSet) {
    if (rule.on !== on || !rule.when.every((c) => holds(c, next))) continue;
    for (const action of rule.then) {
      const change = effect(action, next);
      if (!change || change.to === next[change.field]) continue;
      applied.push({
        rule: rule.id,
        field: change.field,
        from: next[change.field],
        to: change.to,
      });
      next[change.field] = change.to;
    }
  }
  return { record: next, applied };
}
