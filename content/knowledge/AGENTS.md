# The knowledge base

WorkBot's knowledge base: what the company writes down for its employees, one Markdown
document per file. Only `src/lib/knowledge.ts` reads these files, and it validates every
one: a file with a bad name, bad front matter or no `##` heading fails the tests and the
build. `src/lib/policies.ts` is a view of the policies section, which `/policies` shows.
This `AGENTS.md` and the one-line `CLAUDE.md` beside it, which points Claude Code to it, are the only files here that are not documents; the reader skips them.

## Sections

Each section is a folder, and each document is `content/knowledge/<section>/<slug>.md`.
The file name is the slug: lowercase words joined by single hyphens (`SLUG_PATTERN`).

| Section    | What goes in it                                                              |
| ---------- | ---------------------------------------------------------------------------- |
| `policies` | The rules: what you may and may not do. Served at `/policies/<slug>`.        |
| `manuals`  | How to do a task step by step: claim an expense, book a room, ship a parcel. |
| `it`       | Devices, accounts, software and getting IT help.                             |
| `faq`      | One common question per document, answered short, linking to the full text.  |
| `people`   | Pay, benefits, careers and how the company is organised.                     |

A new section needs a new folder and an entry in `SECTIONS` in `src/lib/knowledge.ts`.

## Front matter

Every file opens with YAML front matter between `---` lines. Any key not listed here is
rejected (`DocumentFrontMatterSchema`):

| Field     | What it holds                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `title`   | The document's name, unique in its section. The page shows it as the `#` heading.                                                                                        |
| `owner`   | The team that owns it, one of the `owners` in the customer's file (`content/customers/<id>.json`): today `finance`, `people`, `security`, `legal`, `operations` or `it`. |
| `updated` | The date the content last changed, quoted: `"YYYY-MM-DD"`.                                                                                                               |
| `summary` | One sentence on what it covers. Required in `policies`, which `/policies` lists.                                                                                         |

```md
---
title: Booking Meeting Rooms
owner: operations
updated: "2026-12-14"
---
```

Quote `updated`: unquoted, YAML would read it as a date-time instead of a calendar date.
Change it whenever the content changes, not for typo fixes alone.

## Every heading must stand on its own

Search returns headings, not whole documents: a person, or a model, sees a heading and
the text under it with nothing around it. So each `##` heading must say what it is about
without its document's title:

- Good: `## Refunds above the $200 limit`, `## Booking work travel and hotels`,
  `## Resetting a forgotten password`.
- Bad: `## Purpose`, `## Limits`, `## Questions`, `## Overview`, `## Step 2`.

The text under a heading should also make sense alone: name the thing again rather than
writing "this" or "the above".

## How to write a document

- The body is Markdown, with GitHub extensions such as tables. Use `##` and `###` headings
  only; the title is the `#` heading. Every document has at least one `##` heading.
- Keep sections short enough to scan, each answering one question.
- Write plainly to the reader: "you" for the employee, "we" for the company. Prefer
  concrete limits, amounts, deadlines and channel names to vague guidance.
- Never contradict a policy. When a policy covers the subject, link to it
  (`[Expenses policy](/policies/expenses)`) instead of restating its rules differently.
- In `policies`, start with the policy's purpose and end with its breaches when breaking
  it has consequences. Keep at least 8 policies: a test checks the count and that every
  title is unique.

After adding or editing a document, run `pnpm test:unit`, which validates every file, then
`pnpm build`, and `pnpm knowledge:index` to bring the search index up to date (it rewrites
only the documents that changed).
