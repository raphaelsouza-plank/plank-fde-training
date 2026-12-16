---
name: explainlikeiam5
description: Explains WorkBot features, tickets or code in the plain "explain like I'm five" style, and keeps docs/explain-like-five.md up to date with one entry per finished ticket. Use when the user asks for a simple or ELI5 explanation, runs /explainlikeiam5 [topic or WB-N], or when /implement or /deliver add or update a ticket's entry.
argument-hint: [topic, WB-N or nothing]
---

# Explain like I'm five

Arguments: `$ARGUMENTS`: a topic, a ticket (`WB-N`), or nothing.

- **A topic or a question:** answer it in the style below, in the chat. Change no files.
- **A ticket (`WB-N`):** write or update that ticket's entry in
  `docs/explain-like-five.md` (see "The file"), then show the entry in the chat. A ticket
  that isn't built yet (no commits for it beyond adding it to the backlog) gets the short
  "Not built yet" entry; a built one gets its full entry, moved out of "Not built yet".
- **Nothing:** bring the file up to date. Every ticket that is Done in Linear (team
  WorkBotSquad, `list_issues`) should have an entry, and the "Not built yet" section
  should hold only open tickets. Add, move or fix entries, then say what changed.

Linear: team **WorkBotSquad** (key `WB`). Ticket ids go in commit subjects only, as `(WB-N)`
at the end, never in code, docs or branch names: in the file, an entry is named by the
ticket's **title**, never its id.

## The style

The reader is smart, but new to the project and its jargon. Explain what the feature does
for the people who use WorkBot, not how the code works.

- **One picture per feature.** Start with the ticket title in bold, then a simple everyday
  picture in brackets: `**Tools (giving it hands).**`, `**Research Chain (doing
homework).**`. The picture is a short noun phrase a child would get: a phone, a
  rulebook, a filing cabinet, a sticky note.
- **Two to five short sentences** after it. Say what you can now do, and why it matters.
  Use everyday words; when a real name matters (a command, a page address, a model name),
  give it in backticks and say what it is in the same sentence.
- **Concrete over abstract.** Prefer real numbers and examples ("up to 8 rounds", "at
  most 20 notes a day", "answered 200 dollars") to words like "robust", "seamless" or
  "efficient".
- **Steps as a numbered list** only when the feature really works in steps, each step a
  bold word and one sentence.
- **Be honest about what isn't done:** not merged, not built, or a part left for later.
- No ids, no file-by-file detail, no test counts, no emoji.

Example:

> **Tool Loop (using its hands by itself).** Now WorkBot can decide on its own: "I need the
> calculator, then I'll answer." It can use several tools in a row, up to 8 rounds, and
> runs tools at the same time when it can. Each tool use shows dimmed in the chat.

## The file

`docs/explain-like-five.md` holds one entry per ticket, in the style above.

- Entries go under a section that groups related work (`## The website`, `## Requests`,
  `## The brain`, …), in the order the tickets were built. Add a new section only when a
  ticket starts a new area.
- A ticket that is not finished yet goes under `## Not built yet`, as one or two
  sentences about what it will do. When it is finished, move it to its section and write
  the full entry.
- A ticket built inside another one (as Database in plain Node was inside Tool Loop) gets
  its own entry, and says what it was built with.
- Write only what the ticket's acceptance criteria, its commits and the code show. Read
  them first (`get_issue`, `git log --grep "(WB-N)"`); never invent a feature or a number.
- Keep the rest of the file as it is.

## When other skills use it

The workflow skills run this skill with the Skill tool, `/explainlikeiam5 WB-N`, rather
than writing entries themselves, so these rules apply every time:

- `/setup` runs it after creating the issue's branch, for the short "Not built yet" entry, and
  commits it with the backlog entry.
- `/implement` runs it after the gate passes, for the full entry, so the entry ships in
  the same PR as the feature.
- `/deliver` runs it when a review fix changes what the feature does.

When another skill runs it, it only edits `docs/explain-like-five.md`: no commit, no
other file. The calling skill commits it, as
`Explain <title> in docs/explain-like-five.md (WB-N)` or together with the change that
needed it.
