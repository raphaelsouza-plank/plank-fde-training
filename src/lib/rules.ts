import { z } from "zod";

import {
  customer,
  readContentFile,
  readCustomerFile,
  unique,
} from "./customer.ts";
import { isName, isNumber, readRules } from "./rule-language.ts";
import { parseLevel } from "./settings.ts";

/**
 * The rules engine: the plain `when … then …` rules that tidy and route a record (a
 * contact, a ticket or an invoice) before anyone reads it. The product's rules, in
 * `content/rules.rules`, name no team, so they hold for every customer; the served
 * customer's, in `content/customers/<id>.rules`, run after them and may name its
 * teams. Both are written in the rule language (`src/lib/rule-language.ts`) and parsed
 * once as the module loads, and a mistake (a line that isn't the language, an id used
 * twice across them, a product rule that names a team, a customer rule that names a
 * team the customer doesn't have, a pattern that isn't a regular expression) throws
 * there, so WorkBot never runs on rules it can't trust. `applyRules` never changes the
 * record it is given and lists every change it makes, with the rule that made it.
 */

/** The kinds of record a rule applies to. */
const KindSchema = z.enum(["contact", "ticket", "invoice"]);
export type RecordKind = z.infer<typeof KindSchema>;

/** A name the rule language can write: a letter first, then letters, digits, _ or -, never a keyword. */
const NameSchema = z
  .string()
  .refine(
    isName,
    "A name starts with a letter, then letters, digits, _ or -, and isn't a keyword of the rule language.",
  );

/** A number the rule language can write: digits, a sign and a point, no exponent, not -0. */
const NumberSchema = z
  .number()
  .refine(
    isNumber,
    "A number is digits, with a sign and a point at most: no exponent.",
  );

/** Text a rule holds, on one line: the rule language writes no line break in a string. */
const LineSchema = z
  .string()
  .refine((text) => !text.includes("\n"), "A rule's text holds no line break.");

/** A pattern compiled once at load, case ignored, so a typo fails there, not on a record. */
const PatternSchema = LineSchema.transform((pattern, ctx) => {
  try {
    return new RegExp(pattern, "i");
  } catch {
    ctx.addIssue({
      code: "custom",
      message: "The pattern isn't a regular expression.",
    });
    return z.NEVER;
  }
});

const ConditionSchema = z.discriminatedUnion("type", [
  /** The field is a string that matches the pattern, case ignored. */
  z.strictObject({
    type: z.literal("matches"),
    field: NameSchema,
    pattern: PatternSchema,
  }),
  /** The field is absent, null or blank. */
  z.strictObject({ type: z.literal("missing"), field: NameSchema }),
  /** The field is a number greater than the value. */
  z.strictObject({
    type: z.literal("over"),
    field: NameSchema,
    value: NumberSchema,
  }),
]);

const ActionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("set"),
    field: NameSchema,
    value: z.union([LineSchema, NumberSchema, z.boolean()]),
  }),
  /** Rewrites the field's phone number in E.164, when `normalizePhone` can read it. */
  z.strictObject({ type: z.literal("normalizePhone"), field: NameSchema }),
  /** Sets `company` to the domain of `email`. */
  z.strictObject({ type: z.literal("companyFromEmail") }),
  /** Adds `{ team, reason }` to the record's `flags` list, once, for that team to look at. */
  z.strictObject({
    type: z.literal("flag"),
    team: NameSchema,
    reason: LineSchema.pipe(z.string().trim().min(1)),
  }),
]);

/** One rule as the files hold it: only what the rule language can write, so every rule it accepts prints. */
export const RuleSchema = z.strictObject({
  id: NameSchema.regex(
    /^[a-z0-9-]+$/,
    "An id is lowercase letters, digits and dashes.",
  ),
  on: KindSchema,
  /** Every condition must hold; none means always. */
  when: z.array(ConditionSchema),
  then: z.array(ActionSchema).min(1),
});

export type Rule = z.infer<typeof RuleSchema>;
/** A rule as written, before its pattern is compiled: what the rule language reads and prints. */
export type RuleInput = z.input<typeof RuleSchema>;

/** A rules file whose rules may name only `teams` (none for the product's) and no id in `taken`. */
const rulesSchema = (teams: readonly string[], taken: readonly string[]) =>
  z
    .strictObject({ rules: z.array(RuleSchema) })
    .superRefine(({ rules }, ctx) => {
      const ids = rules.map((rule) => rule.id);
      unique(ids, "rule", ["rules"], ctx, ["id"]);
      ids.forEach((id, index) => {
        if (taken.includes(id)) {
          ctx.addIssue({
            code: "custom",
            message: `The rule "${id}" is already a product rule (content/rules.rules).`,
            path: ["rules", index, "id"],
          });
        }
      });
      rules.forEach((rule, index) => {
        rule.then.forEach((action, at) => {
          const check = (team: unknown) => {
            if (!teams.includes(String(team))) {
              ctx.addIssue({
                code: "custom",
                message: teams.length
                  ? `The rule "${rule.id}" names "${team}", which is no team.`
                  : `The rule "${rule.id}" names the team "${team}": a product rule names no team, so it belongs in the customer's rules file.`,
                path: ["rules", index, "then", at],
              });
            }
          };
          if (action.type === "flag") check(action.team);
          if (action.type === "set" && action.field === "team")
            check(action.value);
        });
      });
    });

/**
 * Parses a rules file's text whose rules may name only `teams` and reuse no id in
 * `taken`, or throws an error that names `file`: the line and column where the text
 * isn't the language, or every rule the schema refuses.
 */
export function parseRules(
  text: string,
  file: string,
  teams: readonly string[],
  taken: readonly string[] = [],
): Rule[] {
  return parseLevel(rulesSchema(teams, taken), readRules(text, file), file)
    .rules;
}

/** The product's rules, which name no team. */
const productRules = (() => {
  const { file, text } = readContentFile("content/rules.rules");
  return parseRules(text, file, []);
})();

/**
 * Parses rules text as the served customer's: it may name only the customer's teams and
 * reuse no product rule's id. Throws as `parseRules` does.
 */
export function parseCustomerRules(text: string, file: string): Rule[] {
  return parseRules(
    text,
    file,
    customer.teams.map((team) => team.id),
    productRules.map((rule) => rule.id),
  );
}

/** The product's rules, then the served customer's, in the order they run. */
export const rules = (() => {
  const own = readCustomerFile(".rules");
  return [...productRules, ...parseCustomerRules(own.text, own.file)];
})();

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
 * A phone number in E.164 (`+15551234567`), or null when it can't be read as one: any
 * character but digits, spaces, `( ) . -` and a leading `+` (an extension such as `x12`,
 * a `#`, two numbers joined by a comma), fewer than 7 digits, or a leading 0 without a
 * `+` (a national trunk prefix, whose country isn't known). Ten digits are taken as North
 * American (+1); a number with a leading + keeps its country code; any other number is
 * taken as already starting with one.
 */
export function normalizePhone(raw: string): string | null {
  // Trimmed first, so no two parts of the pattern can match the same spaces: linear time.
  const phone = /^(\+)?[\d\s().-]+$/.exec(raw.trim());
  if (!phone) return null;
  const international = phone[1] === "+";
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 7 || (!international && digits.startsWith("0"))) {
    return null;
  }
  return !international && digits.length === 10 ? `+1${digits}` : `+${digits}`;
}

/** The domain of an email, `jane@Acme-Supply.co.uk` → `acme-supply.co.uk`, or null. */
function domainOf(email: string): string | null {
  return (
    /^[^@\s]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i
      .exec(email.trim())?.[1]
      ?.toLowerCase() ?? null
  );
}

function holds(condition: Rule["when"][number], record: RuleRecord): boolean {
  const value = record[condition.field];
  switch (condition.type) {
    case "matches":
      return typeof value === "string" && condition.pattern.test(value);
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
      const to = typeof email === "string" ? domainOf(email) : null;
      return to === null ? null : { field: "company", to };
    }
    case "flag": {
      const flags = record.flags ?? [];
      if (!Array.isArray(flags)) return null;
      // Already flagged for the same team and reason: running the rules again adds nothing.
      if (
        flags.some(
          (flag) =>
            flag?.team === action.team && flag?.reason === action.reason,
        )
      ) {
        return null;
      }
      return {
        field: "flags",
        to: [...flags, { team: action.team, reason: action.reason }],
      };
    }
  }
}

/**
 * Runs the rules for `on` (all of them, or only `list`) over a copy of `record`, in
 * order, each rule seeing the changes of the ones before it (so the first routing rule
 * that matches wins). Returns the new record and every change made, with its rule's id;
 * a value a rule would leave as it was is not a change.
 */
export function applyRules<T extends RuleRecord>(
  on: RecordKind,
  record: T,
  list: readonly Rule[] = rules,
): { record: T & RuleRecord; applied: Applied[] } {
  const next: RuleRecord = { ...record };
  const applied: Applied[] = [];
  for (const rule of list) {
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
  return { record: next as T, applied };
}
