# Configuration

What a customer changes is configuration, not code: its file in `content/customers/`, the
product's defaults in `content/defaults.json`, its rules in the
[rule language](#the-rule-language) ([grammar](#grammar)), and each kind of record it
keeps, described in `content/entities/`. The code is the interpreter of those files:
it reads them, refuses what it can't use, and never names a customer, a team or a
model itself (D22).

## What is configuration, and what is code

| A customer changes, in a file                                                           | Where                                   | Stays in code, the interpreter                                                     |
| --------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------- |
| Its name, what it is, the assistant's name, where incidents and HR matters go           | `content/customers/<id>.json`           | The prompts' structure (`src/lib/system-prompt.ts`) that puts them in              |
| Its teams, which team files each kind of request and document, who owns which documents | `content/customers/<id>.json`           | The request model, built from the teams (`requestModel(teams)`), and the triage    |
| Which knowledge sections the web chat may read, and the research desk's subjects        | `content/customers/<id>.json`           | The tools, and the check that a topic names a subject                              |
| Each task's models, and how old a cached page may be                                    | `content/defaults.json`, its `settings` | `resolve` (`src/lib/settings.ts`) and the providers                                |
| How a record is tidied, routed and flagged before anyone reads it                       | `content/rules.rules`, `<id>.rules`     | The grammar (`src/lib/rule-language.ts`) and the rules engine (`src/lib/rules.ts`) |
| A kind of record of its own: its fields, which are required, who may add one            | `content/entities/<name>.json`          | The generator (`src/lib/entity-generator.ts`), which writes its table, route, page |

What stays code on purpose: a request's fields (a new one touches 10 files, per
`docs/architecture.md`, Score), the tools and what they may reach, the access key and
the rate limits, and the prompts' wording around the customer's words. Two customers run
today: Fieldstone Supply (assistant WorkBot, 6 teams) and Harbor Dental (assistant
Molar, 4 teams, the chat on the large model first).

## The levels

A setting has one value, found in three levels, each over the one before, field by
field, in `resolve` (`src/lib/settings.ts`):

1. **The defaults**, `content/defaults.json`: every task's chain of routes (`chat`,
   `generate`, `research`, `investigate`, `summarize`, `extract`, `triage`, `read`,
   `judge`) and `pageMaxAgeMs`, how long `read_url` keeps a page (3,600,000, an hour).
2. **The customer's `settings`**, in `content/customers/<id>.json`: each field it names
   replaces the default, a task's chain whole; the fields it leaves out keep theirs.
   Fieldstone Supply sets none; Harbor Dental sets
   `"routes": { "chat": ["anthropic/large", "anthropic/small"] }`.
3. **`ROUTES`**, the environment variable (`chat=anthropic/large`, comma-separated pairs):
   each route goes first in its task's chain, the task's other routes behind it in their
   order.

A level that names a task, a provider or a size that doesn't exist stops the app as it
starts, naming the field. **A tenant is a build:** `CUSTOMER` (`fieldstone-supply` when
unset, checked against `content/customers/`) is read when the app is built and starts,
so `CUSTOMER=harbor-dental pnpm build && pnpm start` serves Harbor Dental, with no change
to code. One deployment serves one customer. `docs/routing.md` has each task's chain and
why.

## The rule language

The rules that tidy, route and flag a record before anyone reads it are written as lines
a person reads: the product's in `content/rules.rules`, which name no team, and each
customer's beside its file as `content/customers/<id>.rules`, run after them.
`src/lib/rule-language.ts` reads them (an Ohm grammar, the same as the BNF below), and
`src/lib/rules.ts` checks what it reads with its schema: ids unique across both files,
teams the customer has, patterns that are regular expressions, kinds of record that
exist. A file that breaks either stops the app as it starts, naming the file and the line
and column, or the rule.

```
rule route-finance on ticket
  when team is missing
  and title matches "\b(invoices?|payments?|refunds?)\b"
  then set team to "finance"

rule flag-large-invoice on invoice
  when total over 5000
  then flag finance because "An invoice over 5,000: the finance lead approves it."
```

### Grammar

Words in quotes are keywords. Spaces, line breaks and comments may stand between any two
tokens of a rule; inside a token, none may.

```bnf
<file>       ::= <rule>*
<rule>       ::= "rule" <name> "on" <name> [<when>] <then>
<when>       ::= "when" <condition> ("and" <condition>)*
<then>       ::= "then" <action> ("and" <action>)*

<condition>  ::= <name> "is" "missing"
               | <name> "matches" <string>
               | <name> "over" <number>

<action>     ::= "set" <name> "to" <value>
               | "normalize" <name>
               | "company" "from" "email"
               | "flag" <name> "because" <string>

<value>      ::= <string> | <number> | "true" | "false"

<name>       ::= <letter> (<letter> | <digit> | "_" | "-")*     ; never a keyword
<number>     ::= ["-"] <digit>+ ["." <digit>+]
<string>     ::= '"' <char>* '"'
<char>       ::= "\" ('"' | "\")                           ; an escape
               | <any but '"' or a line break>
<comment>    ::= "#" <any but a line break>*

<keyword>    ::= "rule" | "on" | "when" | "and" | "then" | "is" | "missing"
               | "matches" | "over" | "set" | "to" | "normalize" | "from"
               | "flag" | "because" | "true" | "false"
```

- **Keywords** are whole words: `rules` is a name, `rule` is not, so `rule on on contact`
  fails at the second `on`.
- **Strings:** `\"` reads as `"` and `\\` as `\`; any other escape keeps its backslash,
  so a pattern's `\b` or `\w` is written as it is. A string holds no line break.
- **What each part means:**
  - `on` is the kind of record: `contact`, `ticket` or `invoice`.
  - A rule with no `when` always holds, and every condition must hold.
  - `is missing` means absent, null or blank.
  - `matches` is a regular expression, with case ignored.
  - `over` means a number greater than the value.
  - `normalize phone` writes the field's phone in E.164.
  - `company from email` sets `company` to the email's domain.
  - `flag finance because "…"` adds the flag once, for that team.
- **Printing:** `printRules` writes rules back in this form, one block a rule, and
  reading what it prints gives the same rules. The schema accepts only what the language
  can write: names as above, never a keyword, and numbers with no exponent and no -0.

## Rules the model proposes

`pnpm rule "<sentence>"` turns one sentence into one rule for the customer `CUSTOMER`
names (`src/lib/rule-proposal.ts`, `cli/rule.ts`):

1. **Propose.** The `generate` route's first model (Sonnet by default) is shown this
   page's grammar, the fields of each kind of record, the customer's teams and the rules
   there are now, and writes one rule.
2. **Check, with one retry.** Its answer is read by the grammar and checked by the rules
   schema, as a file is: a reused id, an unknown team or field, a flag on other than an
   invoice, or a pattern that could run slowly is refused. A refused answer goes back
   once with the error; a second refusal stops with both errors and writes nothing: at
   most 2 calls.
3. **Dry run.** It prints the rule as the language writes it, then applies it alone to
   up to 100 stored records of its kind (the newest tickets and invoices, the first
   contacts by id) and prints what would change, storing nothing.
4. **Approve.** With `--approve` it asks "Append this rule?"; on a yes, it appends the
   printed rule to `content/customers/<id>.rules`, which the app reads the next time it
   starts. The person approves the line they read; nothing else is written.

## Record kinds from descriptions

A kind of record is one short file, `content/entities/<name>.json`: its name and plural,
`access` (`employee` or `customer`) and its fields, each `text`, `number`, `boolean` or
`email`, required or not, with a maximum length for text. `src/lib/entity-model.ts`
refuses a description it can't build: a name that isn't a lowercase identifier or is a
reserved word, a field named twice or named `id`, `created_at`, `seq` or `key`, two
entities with one name, or a table or route that already exists. `pnpm generate`
(`cli/generate.ts`) then writes, for each entity, 6 files, each starting
`// Generated by pnpm generate`:

| File                                       | What it is                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `src/lib/generated/<name>.ts`              | Its Zod schema and queries (insert, the 100 newest)                                |
| `src/app/api/admin/<plural>/route.ts`      | The API route, behind the access key (`src/app/api/<plural>/` for customer access) |
| `src/app/api/admin/<plural>/types.ts`      | The route's request and response types                                             |
| `src/app/api/admin/<plural>/route.test.ts` | Its test: it creates one, and refuses bad input and a call without the key         |
| `src/app/admin/<plural>/page.tsx`          | The admin page: the 100 newest and a form to add one                               |
| `src/app/admin/<plural>/actions.ts`        | The form's Server Action, behind the same key                                      |

and 2 shared indexes: `src/lib/generated/tables.ts`, every entity's table statement,
spread into the schema, and `pages.ts`, spread into the admin sidebar. Counted at 0f17666 (2026-12-29): `vendor.json` (11 lines,
4 fields) gives 391 lines in its 6 files and `location.json` (10 lines) gives 387, with
30 lines in the 2 indexes: 808 generated lines from 21 lines of description, by a
generator of 877 lines (`entity-generator.ts`, `entity-model.ts`, `entity-files.ts` and
`cli/generate.ts`). `pnpm generate --check` writes nothing and fails, naming the file,
when a generated file differs from its description, is missing or is left over;
`pnpm check` runs it, so a hand edit to a generated file fails the gate.

## The check

`pnpm check` is a turbo task graph (`turbo.json`): the generate check, lint, the format
check and the typecheck of the app, and the site's lint and typecheck, side by side,
each replayed from `.turbo/` while none of its inputs changed. Measured on an M-series
Mac on 2026-12-29 (WB-125's run, `docs/commands.md`): the old sequential chain took 9.7
to 10.1 s, the graph takes 4.2 to 4.4 s cold and 0.17 to 0.18 s warm with nothing
changed. CI restores the cache from its previous run. A failing check is never cached.

## Not built

- **User preferences, a fourth level** over `ROUTES`: a person's own model or settings.
  Nothing asks for it yet, and there is no sign-in to hang it on (a cookie, per
  `docs/architecture.md`, Tradeoffs). It would be worth it with accounts, and would be
  one more level in `resolve`.
- **A monorepo** of `apps/` and `packages/`: today one package with the site beside it.
  It would be worth it when a second app needs the app's code, or when the app's
  typecheck alone passes 30 s; `docs/architecture.md`, Tradeoffs, gives the price.
- **A tenant per request:** one deployment serves one customer, chosen at build time.
  Serving several from one deployment would put `CUSTOMER` on every request, through
  every cache and table; nothing asks for it yet.
