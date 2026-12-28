# Configuration

What a customer changes is configuration, not code: its file in `content/customers/`, the
product's defaults in `content/defaults.json`, and the rules, written in the rule
language below.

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
