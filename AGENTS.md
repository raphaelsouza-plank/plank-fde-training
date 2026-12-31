# WorkBot

An enterprise workflow platform, built over Plank's AI FDE course. It is a Next.js
(App Router) app with TypeScript, Tailwind CSS and shadcn/ui.

## Commands

Use pnpm, not npm or yarn: `pnpm-lock.yaml` is the only lockfile, and `packageManager` in
`package.json` pins the pnpm version. Install with `pnpm install`.

Each command's full detail (what it prints, its limits, what it costs) is in
`docs/commands.md`: read its entry before running a command that spends money, and keep
the entry up to date when you change the command.

- `pnpm dev`: start the dev server
- `pnpm build`: production build
- `pnpm lint`: ESLint
- `pnpm format`: format all files with Prettier (`format:check` only checks)
- `pnpm typecheck`: generate Next.js route types, then `tsc --noEmit`
- `pnpm check`: the fast gate, a turbo task graph: `pnpm generate --check`, lint, format check and typecheck of the app and the site, each replayed from `.turbo/` while its inputs are unchanged (about 0.2 s warm, 4 s cold)
- `pnpm turbo <args>`: turbo with telemetry off (never a bare `turbo` or `npx turbo`, which keep it on); `turbo.json` declares the tasks and turns the remote cache off
- `pnpm test`: every test (`vitest run`): unit and e2e. Run `pnpm build` first, since e2e tests use the production build
- `pnpm test:unit`: unit tests only (Vitest), colocated as `*.test.ts` next to the code; fast, no build needed
- `pnpm test:e2e`: end-to-end tests in `e2e/` against the production build (run `pnpm build` first)
- `pnpm test scripts`: the tests in `scripts/`, which keep the three agent CLIs' configurations in step
- `pnpm test:live`: tests that call real, paid APIs (`src/**/*.live.test.ts`, with the keys
  in `.env.local`). `pnpm test`, the gate and CI never run them. Run them only when a change
  touches a provider's request path or an acceptance criterion needs a live reply, and only
  after the key owner agrees to the cost; `-t <name>` runs one (the list and their costs are
  in `docs/commands.md`)
- `pnpm chat`: WorkBot in the terminal (`cli/chat.ts`), with `/research` and `/investigate`
- `pnpm try:anthropic "<prompt>"`: stream one real reply (needs `ANTHROPIC_API_KEY`)
- `pnpm explain "<question>"`: the explainer in the terminal; spends your Claude Code subscription
- `pnpm eval [--task chat|extract|triage|security|all] [--smoke] [--only <id>|<kind>] [--gate] [--record] [--report <file>]`: the eval suite, each task on its production route (`security`, 20 injection attempts, on the chat's, with `DATABASE_URL=memory://`); `--gate` fails on a hard failure or a mean under 0.7, `--record` appends to `content/eval/scoreboard.jsonl` (shown on /admin/evals); spends ANTHROPIC_API_KEY credit: ask first
- `pnpm eval:calibrate [--collect n]`: the judge against a person's scores in `content/eval/labels.json`; `--collect n` writes n replies for a person to score; spends credit: ask first
- `pnpm eval:generate --task chat|triage|extract --count n`: candidate cases into `content/eval/candidates/` (git ignores it), for review; spends credit: ask first
- `pnpm rule "<sentence>" [--approve]`: the model writes one rule for the served customer from the sentence, shows it and a dry run on the 100 newest stored records of its kind; `--approve` asks, then appends it to `content/customers/<id>.rules`; spends credit: ask first
- `pnpm extract <file or url>` and `pnpm extract:eval`: document extraction and its eval; spend credit: ask first
- `pnpm formats [--save <dir>]`: each document path measured (PDF text, PDF file, scan, Word, spreadsheet to SQL on both sizes), one table, the table in `docs/documents.md` (D27); `--save` writes the files it built; spends credit: ask first
- `pnpm scrape <url> [--pages n]`: suppliers from a web page (1 by default, 20 at most); spends credit: ask first
- `pnpm browse --start <url> "<task>" [--steps n]`: a browser agent (15 steps by default, 50 at most); spends credit: ask first, sandbox only
- `pnpm video <file> [--every n] [--ask "<question>"]`: notes on a recording, a frame every n seconds (2 by default, 90 at most); spends credit: ask first
- `pnpm compare:retrieval`: retrieval two ways on Haiku; spends credit: ask first
- `pnpm routes [--task chat|extract|triage] [--provider anthropic|openai] [--runs n]`: each measured task on each provider's model of each size, one Markdown table of score, cost a case and p95, billed under the `routes` caller; needs DATABASE_URL; spends credit: ask first
- `pnpm frameworks [--topic <id>] [--only langgraph|claude|openai] [--thread <id>]`: the researcher on the agent frameworks (LangGraph, the Claude Agent SDK, the OpenAI Agents SDK), on Haiku: without `--topic`, the comparison of every framework on every topic (18 runs, saved under `.data/frameworks/`); with it, one run; spends credit: ask first
- `pnpm knowledge:index`: rebuild the knowledge search index (embeddings spend Voyage AI credit)
- `pnpm users list | add "<name>" --role <role> [--service] | key <user id> | revoke <key id>`: who may sign in, with their roles and keys; makes the first admin; a key is printed once
- `pnpm inngest`: Inngest's dev server, beside `pnpm dev`
- `pnpm generate [--check]`: an entity's table, module, API route, admin page and test from its description in `content/entities/<name>.json`; `--check` fails when a generated file differs from its description
- `pnpm icons`: regenerate `src/app/favicon.ico` from `src/app/icon.svg`
- `pnpm sync:commands`: rewrite `.opencode/commands/` from `.claude/skills/`; run it whenever a skill changes

Before every commit run `pnpm check && pnpm test:unit && pnpm build && pnpm test:e2e`. CI
runs the same four steps in that order, with `pnpm test scripts` after the unit tests, so
unit tests fail fast before the slow build, and also builds `site/`
(`pnpm --filter workbot-site build`) after the app's build; run that
too when you change `site/`. The video tests (`src/lib/video.test.ts`) need ffmpeg: CI
runs them in a `video` job of its own, which installs it, beside the main job, which sets
`SKIP_VIDEO_TESTS` to leave them out. Locally, `pnpm test:unit` runs them, so install
ffmpeg (`brew install ffmpeg`).

## Where files go

- `src/app/`: routes only (`page.tsx`, `layout.tsx`, `route.ts`), plus files used by a single route
- `src/components/ui/`: shadcn/ui primitives; add them with the shadcn CLI, don't hand-write them
- `src/components/`: shared app components
- `src/lib/`: shared logic and utilities that render nothing
- `src/lib/config.ts`: the only module that reads `process.env`
- `content/knowledge/<section>/<slug>.md`: the knowledge base, 52 Markdown documents in
  5 sections (`policies`, `manuals`, `it`, `faq`, `people`). Only `src/lib/knowledge.ts` reads them; the folder's `AGENTS.md` has the rules
- `content/entities/<name>.json`: an entity's description (`src/lib/entity-model.ts` says
  what it may hold). `pnpm generate` writes its files: `src/lib/generated/`, its route
  under `src/app/api/admin/<plural>/` (or `src/app/api/<plural>/` for customer access)
  and its page under `src/app/admin/<plural>/`. Each generated file starts with
  `// Generated by pnpm generate`: never edit one by hand; change the description and
  run `pnpm generate`, or `pnpm check` fails. Its admin page lists the 100 newest
  records to every signed-in viewer, as every admin page does, and an employee can
  add one there or through its API route, so don't describe data a viewer may not see
- `public/`: static files served as-is
- `cli/`: terminal programs run with plain Node (`cli/chat.ts`); their logic lives in
  `src/lib/` (`session.ts`, `chat-commands.ts`) so it is unit tested. They run with
  `--conditions=react-server`, under which `server-only` is an empty module, so they can
  load `config`, the database and the tools; client components still can't. Every module
  on that path imports the others with relative `./x.ts` paths, not `@/`, which plain
  Node can't resolve
- `site/`: `workbot-site`, a separate Next.js app on port 3001 and a pnpm workspace
  package with its own configs. `pnpm check` lints and typechecks it beside the app; run its other scripts with
  `pnpm --filter workbot-site <script>` (e.g. `dev`, `build`)

Each module in `src/lib/`, `src/inngest/` and the components with logic of their own is
described in `docs/modules.md`: what it does, its limits and the rules it keeps. Read the
entries for the modules you touch before you change them, and update an entry in the same
change when what it says stops being true.

Import with the `@/` alias (`@/lib/utils`), not long relative paths.

## Conventions

- **Server components by default.** A server component renders on the server and sends no
  JavaScript to the browser. Add `"use client"` only when a component needs state, effects,
  event handlers or browser APIs, and keep that client component as small as possible.
- **Page metadata.** Every page exports `metadata = pageMetadata({ title, description, path })`
  from `@/lib/metadata`. It sets the canonical link and the Open Graph and Twitter tags,
  including the share image, which Next.js would not attach to pages outside `src/app/`.
- **Environment variables.** Only `src/lib/config.ts` reads `process.env`. It validates each
  variable and exports typed values; everything else imports `config` from `@/lib/config`. Never import it
  into a client component, because secrets must stay on the server.
- **The customer and its settings: configuration, not code.** A deployment serves the
  customer `CUSTOMER` names (`fieldstone-supply` when unset), read from
  `content/customers/<id>.json` by `src/lib/customer.ts`; a setting starts in
  `content/defaults.json`, a customer's `settings` replace it field by field, and
  `ROUTES` goes over both, all in `resolve` (`src/lib/settings.ts`). Never write the
  assistant's name or a customer's team in code; a client component gets them as props.
  A tenant is a build: set `CUSTOMER` before `pnpm build`. The whole split, what is
  configuration and what stays code, is in `docs/config.md` (D22).
- **Tickets: terminal only.** WorkBot reaches GitHub issues in one repository through
  GitHub's MCP server. `toolsFor` offers find_ticket from a viewer up, and the writes
  only to an employee or above with a confirmation step, which only the terminal has,
  so the web chat never writes a ticket. `GITHUB_TOKEN` and `GITHUB_REPO` are read only in
  `src/lib/config.ts`; without `GITHUB_REPO`, no ticket tool is offered, and a write
  uses the own sealed token of the person `pnpm chat --as` names, else `GITHUB_TOKEN`
  (D20).
- **Data: one copy in one shape.** A new source of tickets or contacts gets a `from…`
  mapper in `src/lib/unified.ts` and is stored only through `upsertTicket` or
  `upsertContact`, which run the rules and keep the newest version. Tools read the
  `Ticket` and `Contact` shapes, never a source's own. A rule goes in
  `content/rules.rules` when it names no team, or in the customer's
  `content/customers/<id>.rules` when it does, written in the rule language
  (`docs/config.md`), not in code. A cached value goes through `cached()`
  (`src/lib/cache.ts`), under the caller, and states its age. A number in
  `docs/data-layer.md` names the run it was measured in (D21).
- **Security: one page.** Who can do what, from someone not signed in to an admin, what
  is decided below the model, what is stored and for how long, and what isn't built are
  in `docs/security.md` (D24). Change it in the same change as a role, a tool's
  `access`, a route's check or a retention window; `pnpm test scripts` fails when a path it names is gone.
- **Live API calls: as few as possible, ideally one.** A call that uses a real API key
  (`pnpm try:anthropic`, or any request that reaches Anthropic or another paid API) spends
  the key owner's credit and quota. Tests, the gate and CI never make one: they pass a fake
  `fetch`, as `src/lib/providers.test.ts` does. Make a live call only when an acceptance
  criterion needs it, with the smallest prompt (`pnpm try:anthropic "Say hi"`, default
  model), once per task, then reuse its output as evidence. Never make one to debug,
  explore, retry or check a key unless the user asks; on an error, report it and stop.
  Always ask first, stating what the call will do (command, model, prompt, number of
  calls) and its estimated cost, expected and worst case at its max tokens, from the
  prices in `ANTHROPIC_MODELS` (`src/lib/providers.ts`). A Claude CLI call (`claude -p`,
  the `claude` provider) spends your own subscription: ask the same way, with
  "subscription usage" in place of a dollar estimate.
- **Claude subscription: local use only.** `claudeCli()` runs the Claude CLI on the
  developer's own subscription, which covers one person's own use. Use it from
  `pnpm chat`, the scripts and, with `LLM_PROVIDER=claude-cli`, the local `pnpm dev`
  server; `config.llmProvider` refuses it in any other environment. Server code gets its
  provider from `getProvider()` in `src/lib/llm.ts`, never from a factory directly.

## Company brain

`brain/` holds what the people and agents building WorkBot need to know and can't read
from one file: the product, the architecture decisions (numbered D1, D2, …), the
customer, Fieldstone Supply, and how we write prose and code.

- **Read the index first.** `brain/README.md` lists every note with the date it was last
  reviewed, the retention rule and how to add a note; open the notes that cover your
  task before you start.
- **Cite the note you relied on,** in your answer, plan or PR: the note's path, or a
  decision's number ("per D9").
- **The brain is not the knowledge base.** `content/knowledge/` holds the customer's own
  documents, which WorkBot's assistant answers from; the brain is for us, and the
  assistant never reads it.

## Where each CLI reads its policy

WorkBot is set up for three coding agents. Each reads the same guides, MCP servers and
skills from its own files, and `pnpm test scripts` fails when they drift apart. No
secret goes in any of them: the two local MCP servers read `.env.local` themselves
(`node --env-file-if-exists=.env.local` in their `pnpm mcp:*` scripts), and each CLI has
its own rule against reading env files.

|             | Claude Code                                                     | Codex                                                                        | OpenCode                                                                                           |
| ----------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Guides      | `CLAUDE.md` in each folder, `@AGENTS.md`                        | `AGENTS.md`, root to the working folder                                      | root `AGENTS.md`, and `instructions` in `opencode.jsonc` (the folder guides and `brain/README.md`) |
| Policy      | `.claude/settings.json`                                         | `.codex/config.toml`                                                         | `opencode.jsonc`                                                                                   |
| MCP servers | `.mcp.json`                                                     | `[mcp_servers.<name>]`                                                       | `mcp`                                                                                              |
| Skills      | `.claude/skills/`                                               | `.agents/skills`, a link to `.claude/skills`, each on in `[[skills.config]]` | `.opencode/commands/`, from `pnpm sync:commands`                                                   |
| Env files   | `deny`: `Read(**/.env)` and `Read(**/.env.local)`, and `rm -rf` | the `workbot` permission profile denies `**/.env` and `**/.env.local`        | `permission.read` denies `*.env` and `*.env.*`, but `.env.example`                                 |
| Asks before | anything not in `allow` (the checks and read-only git)          | anything the profile doesn't allow (`approval_policy = "on-request"`)        | nothing: the shell runs only fixed commands (the checks, read-only git); edits are allowed         |

- **Claude Code** ignores the project's `permissions.allow` until you have trusted the
  workspace once in an interactive session, and says so at the start of a `claude -p`
  run.
- **Codex** loads `.codex/config.toml` only in a trusted project, and ignores some keys
  there, such as `model_provider`: keep those in `~/.codex/config.toml`. It reads all of
  the root `AGENTS.md` because the project sets `project_doc_max_bytes` (its default,
  32 KiB, cuts this file in half). The permission profile needs Codex 0.138 or later, is
  in beta, and applies only when no loaded config sets the older `sandbox_mode`, your own
  included; `--sandbox` on the command line brings the older settings back. Check it on
  its own with `codex sandbox --permission-profile workbot -C . -- cat .env.local`, which
  fails with "Operation not permitted" while `.env.example` still reads.
- **OpenCode**'s glob tool skips dot-folders, so `.opencode/commands` is found with its
  read tool, which lists a folder. Its grep tool is denied: grep has a permission of its
  own, outside the read rule, and could print an env file. In a non-interactive
  `opencode run`, a rule that asks is refused and ends the run (with `--auto`, approved,
  which is why the shell has no rule that asks), while a rule that denies
  comes back as an error the model can work around: to ask it questions, deny the shell for that run with
  `OPENCODE_CONFIG_CONTENT='{"permission":{"bash":"deny"}}'`.

## Claude Code setup

These live in `.claude/` and are shared with every session in this repo.

**Skills** (`.claude/skills/`). Each one works on a local branch, commits and stops; none
pushes or opens a PR, except `/deliver`, which pushes and opens the PR but never merges.

- `/development-loop <task description>`: runs a task end to end with the four below:
  `/issue`, `/setup`, `/implement`, then `/deliver`, going back to `/implement` when
  `/deliver` reports a failure (at most 3 rounds; manual criteria never count as one),
  until the PR is open with CI passing after the review and the final checks. It
  stops and reports when the review escalates. Every skill stops and asks before a major
  or critical decision. With `--base <branch>` first, the ticket is stacked on that
  unmerged branch: `/setup`, `/implement` and `/deliver` get the same `--base`, so the
  branch starts from it and the PR targets it, showing only this ticket's diff
- `/issue <task description>`: drafts a WorkBotSquad Linear issue with 2 to 5 acceptance
  criteria: plain-language user stories, plus technical, live-call and manual
  ("(Tested manually.)") criteria only when the description gives them, with examples
  from earlier tickets, and 1 to 4 invariants (rules that hold for every input). It
  questions anything unclear: the approved draft locks the outcome before any code. It
  writes the whole draft as text, then asks for approval, the size label, the due date
  and any open question as choices (the approval question repeats the whole
  description, so it is always in view), then creates it in Todo. It touches no branch
  or file
- `/setup <WB-N> [--base <branch>]`: for an existing issue, a `<type>/<kebab-title>`
  branch from the latest main (or from `--base`) and a commit adding the ticket to `docs/backlog.md` and its "Not built yet" entry
  to `docs/explain-like-five.md`
- `/implement <WB-N> [description]`: implements that issue on its branch (using the
  skills below where they fit) under its principles (minimal, typed at the edges,
  guardrails at every boundary, fail loudly), writes its tests (one per criterion, and
  one per invariant that tries to break it), runs the full gate, runs `/simplify` and
  the gate again, moves the ticket from Todo to Done in `docs/backlog.md` beside its
  explain entry, and grades every acceptance criterion and invariant with evidence (a
  manual criterion as MANUAL, for the user to check)
- `/deliver <WB-N> [--base <branch>]`: runs the full gate and checks every acceptance criterion and
  invariant; only if all pass, opens the PR (against main, or `--base`) with the Linear
  link and watches CI. Then one
  round of `/pr-review`: it fixes defensible critical and high findings and clear medium
  wins, asks before any fix that changes the design, runs `/simplify` after the fixes,
  and stops and reports when a critical or high finding is left standing.
  Then, in parallel, a security and pen test and a live usage test (two Sonnet
  subagents against a local `pnpm start` on the in-memory database, with no paid keys;
  their scripts stay out of git, and each real problem fixed gets a committed test).
  Screenshots of changed pages go on the Linear issue. Each step is logged as a PR
  comment, and the PR description is written bottom line first. On a failure before
  the review it reports and stops; it never implements or merges
- `/explainlikeiam5 [topic | WB-N]`: explains a feature in plain words, or writes a
  ticket's entry in `docs/explain-like-five.md`, the plain-words guide to every ticket.
  `/setup`, `/implement` and `/deliver` run it with the Skill tool: `/setup` adds each new
  ticket under "Not built yet", `/implement` writes its full entry in the ticket's PR, and
  `/deliver` updates it when a review fix changes the feature
- `/overview [topic]`: writes or refreshes `docs/overview.md`, a short, half-technical
  overview of the project (what it does, how its parts fit, what each folder is for, the
  key decisions), or answers a question about one part in the chat. It is run by hand,
  before a presentation; no other skill runs it
- `/component <Name>`: a shared UI component from shadcn/ui primitives, with a colocated test
- `/api-route <name> [methods]`: an API route with Zod schemas, a 400 on bad input, and tests
- `/pre-deploy`: typecheck, unit tests, stray `console.log` under `src/` and missing env
  variables, answered as a pass/fail table and a verdict
- `/pr-review [pr-number] [invariants]`: reviews a PR (`gh pr diff <n>`), or the current
  branch (`git diff main...HEAD`), with the four reviewers below, briefed with the
  issue's invariants when given and the principles new code keeps, then writes one review
  grouped by severity, with duplicates merged, ending with the verdict line: APPROVE,
  APPROVE WITH SUGGESTIONS, REQUEST CHANGES, or NEEDS A PERSON when a finding is for a
  person. In an interactive session it then asks, in a dialog, which findings to fix,
  fixes those on the branch under review, runs the gate and commits; it never pushes.
  In `claude -p` (the merge queue's reviews) it stops at the verdict line.

In a skill's text, never write a dollar sign before a digit (`$200`): Claude Code
replaces `$0`, `$1`, … with the skill's arguments. Write "200 dollars" instead.

**Reviewers** (`.claude/agents/`): read-only subagents on Sonnet that each answer with
findings only, by severity, as `[severity] file:line: problem. Fix: one-line fix.`

- `bug-hunter`: correctness, edge cases and test gaps
- `performance-reviewer`: client JavaScript, prerendering, slow work and heavy assets
- `security-reviewer`: secrets, input validation, injection, headers and dependencies
- `brief-reviewer`: the change against its brief (the issue's task, the files it may
  change, the test it names, its criteria), marking `for a person` what a merge queue
  can't decide: a blocking item outside the brief, or a criterion the brief got wrong

**Hook** (`.claude/settings.json`): after every Edit or Write, Prettier formats the changed
file (`prettier --write --ignore-unknown`), so edits made by Claude already pass
`pnpm format:check`.

**Folder guides**: `src/app/api/AGENTS.md` (API route layout, schemas, status codes),
`content/knowledge/AGENTS.md` (sections, front matter and headings) and `site/AGENTS.md`
load when an agent works in those folders; the one-line `CLAUDE.md` beside each
(`@AGENTS.md`) is how Claude Code reads it.

**MCP servers** (`.mcp.json`; approve each once in Claude Code, then `/mcp` shows it
connected):

- `workbot-database` (`pnpm mcp:database`, entry point `mcp/database.ts`): read-only
  `query`, `schema` and `describe-table` tools and a `db://tables` resource over the
  database. Needs `DATABASE_URL` set to a `postgres://` URL in `.env.local`.
- `workbot-posthog` (`pnpm mcp:posthog`, entry point `mcp/posthog.ts`): `get-events`,
  `get-event-definitions` and `check-event-fired` over the PostHog project, without
  PostHog's own `$` properties. Needs `POSTHOG_PROJECT_ID` and `POSTHOG_PERSONAL_KEY` (a
  personal API key, `phx_…`) in `.env.local`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
