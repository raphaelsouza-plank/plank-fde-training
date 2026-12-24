# Company brain

What the people and coding agents who build WorkBot need to know and can't read from one
file: what WorkBot is for, the decisions behind it, the customer and how we write. Read
this index first, open the note that covers your task, and cite the note you relied on
(`brain/product/workbot.md`, or a decision's number, such as "D4").

The brain is not the knowledge base. `content/knowledge/` holds the customer's own
documents, which WorkBot's assistant answers from; the brain is for us, and the assistant
never reads it.

For the whole project on one page (what it does, how its parts fit, what each folder is
for and the key decisions), read [docs/overview.md](../docs/overview.md), which
`/overview` writes from these notes.

## Index

| Note                                                | What it covers                                                                                 | Reviewed   |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------- |
| [WorkBot](product/workbot.md)                       | Its surfaces, who uses each, and what WorkBot does not do                                      | 2026-12-17 |
| [Decisions](architecture/decisions.md)              | Every architecture decision, numbered D1, D2, …, and what reverses each                        | 2026-12-24 |
| [Principles](architecture/principles.md)            | The 7 principles WorkBot is built to, a check for each, and the 4 questions to ask of a change | 2026-12-23 |
| [Fieldstone Supply](customers/fieldstone-supply.md) | The customer's teams, its documents, what it asked for and was promised                        | 2026-12-23 |
| [Writing](style/writing.md)                         | How we write docs, comments, tickets and PRs                                                   | 2026-12-17 |
| [Code](style/code.md)                               | How we write code: where it goes, types at the edges, tests                                    | 2026-12-17 |

## Retention

- **Review every note at least every 90 days.** A review means reading the note beside the
  files it links and fixing what changed. Then set its Reviewed date in the index to the
  day of the review.
- **A note 90 days past its Reviewed date moves to `archive/`,** keeping its path
  (`archive/product/workbot.md`), and leaves the index. An archived note is history: don't
  rely on it without reviewing it back into place.
- **Decisions are never archived.** A decision that no longer holds stays in
  `architecture/decisions.md`, marked reversed and by what, so its number keeps meaning
  the same thing.

## Adding a note

1. **Check the index first.** If a note already covers the subject, add to it instead.
2. **Put it in a folder by subject** (`product/`, `architecture/`, `customers/`, `style/`,
   or a new one when nothing fits), as `<folder>/<kebab-name>.md`.
3. **Open with the point,** in a sentence or two, then the detail, as in
   [Writing](style/writing.md).
4. **Link the file behind every claim taken from code** (`../../src/lib/agent.ts`), so the
   review can read the file beside the note. A link must point to a file that exists.
5. **Add a row to the index** with today's date as Reviewed, written YYYY-MM-DD. `pnpm test scripts` fails
   when a note is missing from the index, a date is missing, or a link is broken.
6. **A new decision** goes at the end of `architecture/decisions.md` with the next number.
   Never renumber: later work cites decisions by number.
