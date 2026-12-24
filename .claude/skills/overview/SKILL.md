---
name: overview
description: Writes or refreshes docs/overview.md, a short, half-technical overview of WorkBot for a technically skilled reader new to the project (what it does, how its parts fit, what each folder is for, the key decisions and their price), or answers a question about one part in the same style. Use when the user asks for an overview, a presentation of the project, a map of the repository, or runs /overview [topic].
argument-hint: [topic or nothing]
---

# Project overview

Arguments: `$ARGUMENTS`: a topic, or nothing.

- **Nothing:** write or refresh `docs/overview.md` from what is merged on main, then say
  in the chat what changed since the last version.
- **A topic or a question** (for example "tickets", "how a document is filed"): answer it
  in the chat in the style below, naming the folders and files involved. Change no file.

The overview is refreshed by hand, before a presentation; no other skill runs this one.

## The reader

Technically skilled, new to WorkBot. They want the decisions, how it works and why it was
built that way, not the functions, the syntax or the language. Half plain words, half
technical: name the part, then say what it does for the project.

## Sources

Read these before writing, and state only what they show. Never invent a feature, a
number or a decision; when the sources disagree, the code wins, and say so in the chat.

- `brain/README.md`, then `brain/product/workbot.md`, `brain/customers/`,
  `brain/architecture/decisions.md` (every decision, D1 onward) and
  `brain/architecture/principles.md`
- `docs/architecture.md` (the system, the flows, the tradeoffs, reliability, what is
  missing) and `docs/modules.md` (what each module does)
- `docs/explain-like-five.md`, for what each feature does for its users, and its
  `## Not built yet`
- `docs/integrations.md`, for the outside systems
- `AGENTS.md`, for the commands, the coding agents and the development loop
- the folder tree (`ls` of the repository root, `src/`, `src/app/`, `src/lib/`,
  `content/`, `.claude/`)

## The document

`docs/overview.md` has exactly these 8 sections, in this order, under a `# WorkBot overview`
title and a one-line note that `/overview` writes it:

1. `## WorkBot in one paragraph`: who it is for (the customer), what it does today, and
   how it is deployed.
2. `## What a person can do`: one line per thing a person can do, with the page or
   command where they do it.
3. `## How it fits together`: one Mermaid diagram of the main parts (the browser and the
   terminal, the Next.js app, Postgres, Inngest, the model provider, the outside services
   such as GitHub), then the path of one chat message as a short numbered list.
4. `## The map of the repository`: one entry per folder or group of files, the path in
   backticks, then what it does for the project in 1 to 3 sentences. Cover at least
   `src/app/`, `src/lib/`, `src/components/`, `src/inngest/`, `cli/`, `mcp/`, `site/`,
   `content/`, `brain/`, `docs/`, `.claude/`, `scripts/` and `e2e/`.
5. `## The key decisions`: 8 to 10 decisions, the ones that shape the most, each as the
   choice, why, and its price, citing its number ("D1").
6. `## Safety and cost`: how WorkBot guards its paid routes, untrusted text and secrets,
   and how cost and quality are watched.
7. `## How it is built`: the development loop and its skills, the reviewers, the gate,
   CI and the coding agents.
8. `## What is not built yet`: what is missing and the known limits, each in one line.

## The style

- **Bottom line first.** Each section opens with its point in one sentence.
- **Short sentences, everyday words.** Explain a term the first time it appears.
- **Paths in backticks,** written as they are in the repository, so each one can be
  checked: a folder ends in `/`, a file has its extension.
- **Cite decisions by number** ("per D20"), never by ticket.
- **Concrete:** real limits and counts from the sources ("20 messages in 5 minutes"),
  never "robust" or "seamless".
- **No ticket ids, no test counts, no emoji,** no dates of when something was built.
- **Shorter than `docs/explain-like-five.md`,** with no hard limit: one entry per part,
  never one per ticket.

`scripts/overview-doc.test.ts` checks the 8 sections, that every path in backticks
exists, that every decision cited exists, and the absence of ticket ids and emoji. Run
`pnpm test scripts` after writing.
