# Company policies

## One policy per file

Each policy is one Markdown file here, named `<slug>.md`. The file name is the slug and
the address: `remote-work.md` is served at `/policies/remote-work`. Slugs are lowercase
words joined by single hyphens (`SLUG_PATTERN` in `src/lib/policies.ts`).

Only `src/lib/policies.ts` reads these files, and it validates every one. A new file shows
up on `/policies` automatically, and a file with a bad name or bad front matter fails the
tests and the build. This `CLAUDE.md` is the one file here that is not a policy; the
reader skips it.

## Front matter

Every file opens with YAML front matter between `---` lines. These four fields are
required, and any other key is rejected (`PolicyFrontMatterSchema`):

| Field     | What it holds                                                                    |
| --------- | -------------------------------------------------------------------------------- |
| `title`   | The policy's name, unique across policies. It is the page's heading.             |
| `summary` | One sentence on what the policy covers, shown on `/policies` and in previews.    |
| `owner`   | The team that owns it: `finance`, `people`, `security`, `legal` or `operations`. |
| `updated` | The date the content last changed, quoted: `"YYYY-MM-DD"`.                       |

```md
---
title: Travel
summary: When to travel for work, how to book it, and what class of travel and hotel the company covers.
owner: finance
updated: "2026-11-02"
---
```

Quote `updated`: unquoted, YAML would read it as a date-time instead of a calendar date.

## How to write a policy

- The body is Markdown, with GitHub extensions such as tables, rendered by
  `src/components/markdown.tsx`.
- Start with `## Purpose`: why the policy exists and who it applies to.
- Use `##` and `###` headings only. The page already shows `title` as its `#` heading.
- Keep sections short enough to scan, each answering one question ("What you can claim",
  "Where you can work").
- Write plainly to the reader: "you" for the employee, "we" for the company. State rules
  directly, and prefer concrete limits, amounts and deadlines to vague guidance.
- End with `## Breaches` when breaking the policy has consequences.
- Change `updated` whenever the content changes, not for typo fixes alone.
- Keep at least 8 policies: a test checks the count and that every title is unique.

After adding or editing a policy, run `pnpm test:unit`, which validates every file, then
`pnpm build`.
