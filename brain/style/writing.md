# Writing

Write for a smart reader who is new to the project: the point first, in plain words, with
the real numbers, and nothing the code or the tickets don't show. These rules hold for
docs, the brain, code comments, tickets, commit messages and PRs alike.

## The rules

- **Bottom line first.** Open with the outcome or the point in one or two sentences, then
  the detail. A PR description, a PR comment and a code comment all start this way
  ([.claude/skills/deliver/SKILL.md](../../.claude/skills/deliver/SKILL.md)).
- **Concrete over abstract.** "10 requests an hour per IP", "up to 8 tool rounds", "about
  0.035 dollars a message", never "robust", "seamless" or "efficient".
- **Every number has a source.** A limit, price or count names the file or document it
  comes from, as [docs/architecture.md](../../docs/architecture.md) does in its table of
  sources. In the brain, link the file.
- **Plain words, short sentences.** Name a command, a route or a model in backticks and
  say what it is in the same sentence. Use a list for steps or parallel items, a table to
  compare, prose for reasons.
- **Same term for the same thing.** A request is always a request, a note always a note;
  don't vary words for style.
- **Be honest about what isn't done:** not built, not merged, a part left for later, a
  promise that is only a proposal.
- **Write "200 dollars", not a dollar sign before a digit.** In a skill, Claude Code
  replaces `$0`, `$1`, … with the skill's arguments, so the rule holds everywhere
  ([AGENTS.md](../../AGENTS.md)).

## Where each kind of text follows its own form

- **Tickets:** user stories first ("As an employee, I can …"), then technical, live-call
  and manual criteria, 2 to 5 in all, plus 1 to 4 invariants
  ([.claude/skills/issue/SKILL.md](../../.claude/skills/issue/SKILL.md)).
- **Commits:** a subject that says what changed and why, ending with the ticket id as
  `(WB-N)`. Ticket ids go in commit subjects only, never in code, docs or branch names.
- **Plain-words guide:** one entry per ticket in
  [docs/explain-like-five.md](../../docs/explain-like-five.md), the title in bold, a
  picture a child would get, then 2 to 5 short sentences
  ([.claude/skills/explainlikeiam5/SKILL.md](../../.claude/skills/explainlikeiam5/SKILL.md)).
- **Knowledge base documents** are the customer's, written for its employees, with `##`
  headings that stand on their own
  ([content/knowledge/AGENTS.md](../../content/knowledge/AGENTS.md)).
