import * as ohm from "ohm-js";

import type { RuleInput } from "./rules.ts";

/**
 * The rule language: the rules files (`content/rules.rules`, and each customer's
 * `content/customers/<id>.rules`) written as lines a person reads, which `readRules`
 * turns into the rule objects `rules.ts` checks with its schema, and `printRules` writes
 * back. Its grammar, in BNF, is in `docs/config.md`; this is the same grammar in Ohm.
 *
 *     # A comment runs to the end of its line.
 *     rule route-finance on ticket
 *       when team is missing
 *       and title matches "\b(invoices?|payments?)\b"
 *       then set team to "finance"
 *
 * Keywords are lexical rules, and a name is never a keyword, so `rule on on ticket` fails
 * where it stands. In a string, `\"` and `\\` decode to `"` and `\`, and any other
 * escape keeps its backslash, so a pattern's `\b` is written as it is. The language
 * checks the shape only: which kinds, teams and ids are allowed is the schema's job.
 */
/** The grammar's Ohm source: what the model is shown when it proposes a rule. */
export const GRAMMAR = String.raw`
  Rules {
    File = Rule*
    Rule = rule name on name When? Then
    When = when NonemptyListOf<Condition, and>
    Then = then NonemptyListOf<Action, and>

    Condition = name is missing      -- missing
              | name matches string  -- matches
              | name over number     -- over

    Action = set name to Value                   -- set
           | normalize name                      -- normalizePhone
           | word<"company"> from word<"email">  -- companyFromEmail
           | flag name because string            -- flag

    Value = string | number | true | false

    word<w> = w ~namePart
    rule = word<"rule">
    on = word<"on">
    when = word<"when">
    and = word<"and">
    then = word<"then">
    is = word<"is">
    missing = word<"missing">
    matches = word<"matches">
    over = word<"over">
    set = word<"set">
    to = word<"to">
    normalize = word<"normalize">
    from = word<"from">
    flag = word<"flag">
    because = word<"because">
    true = word<"true">
    false = word<"false">
    keyword = rule | on | when | and | then | is | missing | matches | over | set
            | to | normalize | from | flag | because | true | false

    name = ~keyword letter namePart*
    namePart = alnum | "_" | "-"
    number = "-"? digit+ ("." digit+)?
    string = "\"" char* "\""
    char = "\\" ("\"" | "\\")  -- escape
         | ~("\"" | "\n") any  -- plain

    space += comment
    comment = "#" (~"\n" any)*
  }
`;

const grammar = ohm.grammar(GRAMMAR);

const semantics = grammar.createSemantics().addOperation<unknown>("value", {
  File: (rules) => ({ rules: rules.children.map((rule) => rule.value()) }),
  Rule: (_rule, id, _on, kind, when, then) => ({
    id: id.sourceString,
    on: kind.sourceString,
    when: when.children.at(0)?.value() ?? [],
    then: then.value(),
  }),
  When: (_when, list) => list.asIteration().children.map((c) => c.value()),
  Then: (_then, list) => list.asIteration().children.map((a) => a.value()),
  Condition_missing: (field, _is, _missing) => ({
    type: "missing",
    field: field.sourceString,
  }),
  Condition_matches: (field, _matches, pattern) => ({
    type: "matches",
    field: field.sourceString,
    pattern: pattern.value(),
  }),
  Condition_over: (field, _over, value) => ({
    type: "over",
    field: field.sourceString,
    value: value.value(),
  }),
  Action_set: (_set, field, _to, value) => ({
    type: "set",
    field: field.sourceString,
    value: value.value(),
  }),
  Action_normalizePhone: (_normalize, field) => ({
    type: "normalizePhone",
    field: field.sourceString,
  }),
  Action_companyFromEmail: (_company, _from, _email) => ({
    type: "companyFromEmail",
  }),
  Action_flag: (_flag, team, _because, reason) => ({
    type: "flag",
    team: team.sourceString,
    reason: reason.value(),
  }),
  true: (_true) => true,
  false: (_false) => false,
  number(_sign, _whole, _point, _fraction) {
    return Number(this.sourceString);
  },
  string: (_open, chars, _close) =>
    chars.children.map((c) => c.value()).join(""),
  char_escape: (_backslash, char) => char.sourceString,
  char_plain: (char) => char.sourceString,
});

/** Whether the language reads `text` as a name: a letter first, never a keyword. */
export const isName = (text: string) => grammar.match(text, "name").succeeded();

/** Whether the language writes `n` so it reads back the same: no exponent, not -0. */
export const isNumber = (n: number) =>
  grammar.match(String(n), "number").succeeded() && !Object.is(n, -0);

/**
 * The rules written in `text`, as the plain objects the schema in `rules.ts` checks, or
 * an error naming `file` and the line and column where the text stops making sense.
 */
export function readRules(text: string, file: string): { rules: unknown[] } {
  const match = grammar.match(text);
  if (match.failed()) {
    throw new Error(`${file} isn't a rules file: ${match.shortMessage}`);
  }
  return semantics(match).value() as { rules: unknown[] };
}

/** A string in the language: `"` and a `\` that would read as an escape get a backslash. */
function quote(value: string): string {
  if (value.includes("\n")) {
    throw new Error(`A rule's text can't hold a line break: ${value}`);
  }
  return `"${value.replace(/\\(?=["\\]|$)|"/g, (c) => `\\${c}`)}"`;
}

/** A condition as the language writes it. */
function condition(c: RuleInput["when"][number]): string {
  switch (c.type) {
    case "missing":
      return `${c.field} is missing`;
    case "matches":
      return `${c.field} matches ${quote(c.pattern)}`;
    case "over":
      return `${c.field} over ${c.value}`;
  }
}

/** An action as the language writes it. */
function action(a: RuleInput["then"][number]): string {
  switch (a.type) {
    case "set":
      return `set ${a.field} to ${typeof a.value === "string" ? quote(a.value) : a.value}`;
    case "normalizePhone":
      return `normalize ${a.field}`;
    case "companyFromEmail":
      return "company from email";
    case "flag":
      return `flag ${a.team} because ${quote(a.reason)}`;
  }
}

/** A clause's lines: the first after its keyword, each one after it after `and`. */
const clauses = (keyword: string, texts: string[]) =>
  texts.map((text, index) => `  ${index ? "and" : keyword} ${text}`);

/** Rules written in the language, one block each, which `readRules` reads back as they were. */
export function printRules(rules: readonly RuleInput[]): string {
  return rules
    .map((rule) =>
      [
        `rule ${rule.id} on ${rule.on}`,
        ...clauses("when", rule.when.map(condition)),
        ...clauses("then", rule.then.map(action)),
      ].join("\n"),
    )
    .join("\n\n")
    .concat(rules.length ? "\n" : "");
}
