# WorkBot overview

What WorkBot is, how its parts fit, what each folder is for and why it was built this way.
`/overview` writes this page from the brain, the architecture and the module notes; the
plain-words guide to every feature is [explain-like-five](explain-like-five.md).

## WorkBot in one paragraph

WorkBot is Fieldstone Supply's internal assistant and request desk. Employees ask it
about the company's policies and file work for another team (by form, chat, voice, an
email-like message or a document), and admins watch the requests, the documents and what
the models cost. Developers get the same assistant in the terminal, with more tools:
investigations, the explainer, evals, and finding and filing GitHub tickets. It is one
Next.js app on Vercel with one Postgres database, a workflow engine (Inngest) for the
jobs that outlive a request, and Anthropic's Claude models behind every AI feature.

## What a person can do

Each line is one thing a person can do, and where.

- **Ask about policies** in the chat at `/chat`: the assistant
  searches the FAQ and policies and names the document it used.
- **File a request** for another team at `/requests/new`, by form or from a document, then
  follow it on `/requests`.
- **Report a problem out loud** at `/voice`: at most 2 questions, then it files the request.
- **Ask for a view of the requests** at `/dashboards`: the model builds a dashboard, a form
  or a timeline from a fixed set of components.
- **Upload documents** to the inbox at `/admin/inbox`: each is read, and a doubtful one
  waits up to 3 days for a person to approve or reject it.
- **Watch the system** on the admin pages: request counts, prompt versions and their
  split, the cost of every model call, eval scores, tickets, and what the assistant
  remembers about a visitor (erasable); `/admin/assistant` puts the assistant inside the
  console.
- **Work in the terminal** with `pnpm chat`: every knowledge section, `/research`,
  `/investigate`, and the ticket tools that find, file and comment on GitHub issues.
- **Read documents, the web and recordings** from the terminal: `pnpm extract` turns a
  file or page into a record, `pnpm scrape` lists suppliers from a web page (20 pages at
  most), `pnpm browse` runs a browser agent (50 steps at most) and `pnpm video` writes
  notes on a recording, a frame every few seconds.

## How it fits together

One Next.js app does the pages, the API and the AI calls, and the terminal runs the same
code on a developer's machine; everything either keeps is in one Postgres.

```mermaid
flowchart LR
  browser["Browser<br/>pages, chat, voice, admin"]
  terminal["Terminal<br/>pnpm chat and the other commands"]
  app["WorkBot app<br/>Next.js on Vercel"]
  code["src/lib<br/>the same code, in the app or run locally"]
  db[("Postgres<br/>rows, search, vectors")]
  inngest["Inngest<br/>approval, reminders, watch, ticket sync"]
  anthropic["Anthropic<br/>Haiku, Sonnet, Opus"]
  outside["Outside services<br/>GitHub, Voyage AI, Brave Search, PostHog"]

  browser --> app --> code
  terminal -- "runs locally" --> code
  code --> db
  code --> anthropic
  code --> outside
  app <-- "events and steps" --> inngest
```

The path of one chat message:

1. **Arrives.** The browser posts the conversation to `/api/chat`; a cookie stands in for
   the person.
2. **Checked.** At most 20 messages in 5 minutes per browser and 10 requests an hour per
   IP; a refusal comes before any model call.
3. **Prepared.** It reads the prompt version for this visitor (an A/B split) and the
   chat's memory note: facts kept from earlier chats.
4. **Fitted.** A conversation over 24,000 estimated tokens keeps its first and newest
   messages, and the small model summarizes the rest.
5. **Answered.** The chat model streams the reply, using the knowledge tools for up to 8
   rounds. Every call is traced with its tokens and dollars, never its text.
6. **Remembered.** After the reply, the small model keeps at most 3 new facts about the
   visitor.

## The map of the repository

Each entry is one folder or group of files and what it does for the project.

- `src/app/`: the routes only: pages (`/chat`, `/requests`, `/voice`, `/dashboards`,
  `/admin/...`), the API under `src/app/api/`, and Server Actions. Each page is a server
  component unless it needs the browser.
- `src/lib/`: the logic, which renders nothing: the chat, the agent loop
  (`src/lib/agent.ts`), the tools, document extraction, memory, prompts, tracing and the
  integrations. Most files have a test beside them.
- `src/lib/config.ts`: the only file that reads environment variables; it checks each one
  and keeps secrets on the server.
- `src/lib/schema.ts`: the database tables, created by the app itself on first use.
- `src/lib/providers.ts` and `src/lib/routing.ts`: the models and their prices, and which
  model each task uses, with its fallbacks.
- `src/components/`: shared UI, built from the shadcn/ui primitives in
  `src/components/ui/`.
- `src/inngest/`: the jobs that outlive a request: document approval, the daily
  reminders, the hourly watch on failures and spend, and the ticket sync every 15
  minutes.
- `cli/`: the terminal programs (`pnpm chat`, `pnpm eval`, `pnpm explain` and the
  rest). Their logic lives in `src/lib/`, so it is tested like the app's.
- `mcp/`: 2 MCP servers for the coding agents: read-only access to the database and to
  the PostHog analytics.
- `site/`: the public site, a second Next.js app with no database and no model calls.
- `content/knowledge/`: the customer's documents (policies, manuals, IT, FAQ, people) as
  Markdown in Git; the assistant answers from these only.
- `content/customers/fieldstone-supply.json`: the customer in configuration: its name, the assistant's name,
  and each team with what it handles, so the code names no customer.
- `content/eval/`: the eval cases, the golden answers, a person's scores for the judge,
  and the scoreboard shown on `/admin/evals`.
- `brain/`: what the people and agents building WorkBot need to know: the product, the
  customer, the numbered decisions, the principles and how we write. The assistant never
  reads it.
- `docs/`: the architecture, the module notes, the commands, the backlog, the
  comparisons (frameworks, retrieval, integrations) and the plain-words guide.
- `.claude/`: the skills that run the development loop (`.claude/skills/`) and the 4
  read-only reviewers (`.claude/agents/`); `.codex/config.toml` and `.opencode/commands/`
  give Codex and OpenCode the same skills.
- `scripts/`: tests that keep the docs, the brain and the 3 coding agents' settings true
  to the repository.
- `e2e/`: end-to-end tests against the production build, run before every merge.

## The key decisions

Each decision is the choice, why, and what it costs; the full record is in
[brain/architecture/decisions.md](../brain/architecture/decisions.md).

- **One Postgres for every row, vectors included** (D1, D12). One store for requests,
  memory, traces, search by words and by meaning. Price: the app creates its own schema,
  with no migration tool, and vector search grows with one database.
- **One model provider, Anthropic** (D2). One API, one bill, one set of prices. Price:
  when Anthropic is down, every AI feature is down.
- **Haiku as the default chat model** (D4). The small model answers the chat; each task
  has its own row in a routing table (D17). Price: weaker answers on hard questions, for
  about a twentieth of the cost.
- **An hourly budget per IP on the public chat** (D5, now reversed for the staff pages:
  they need a key and a role), and **a cookie for the chat's visitor** (D7). Price: a new
  browser starts with no chat memory, and reviewers are team addresses, not people.
- **Conversations stay in the browser; traces hold no content** (D6, D14). No chat
  transcript is kept on the server: only the facts to remember, which a person can erase,
  beside the requests and documents people file. Price: a bad answer can't be replayed from the server.
- **Our own agent loop, with budgets** (D10, D16). Every agent stops at a step, dollar or
  time limit. Price: we own the loop's code; frameworks are used only where they earn it
  (the Claude Agent SDK for the explainer).
- **The knowledge base is Markdown in Git** (D11). Reviewed like code. Price: changing a
  policy takes a commit and a deploy.
- **Inngest for the jobs that outlive a request** (D13). Steps that retry alone and waits
  of days that survive a deploy. Price: another vendor and 2 keys per environment.
- **Evals as the development loop** (D18). A change to a prompt or a model is scored on
  fixed cases before it ships. Price: a judged case costs about 20 times a checked one.
- **GitHub's MCP server for tickets, with a sync of our own** (D20). The only route
  measured end to end, with nothing to buy. Price: every filing is the token's account,
  not the person who asked.

## Safety and cost

Every paid route keeps to a budget, outside text is treated as data, and
every model call is priced.

- **Paid routes:** the chat is open to anyone, held by the budgets in step 2 of the chat
  path. The other routes that call a model (generated views, intake, voice, documents,
  the document form, the inbox upload and recordings) need a signed-in caller with the
  role for them, and keep the same budget. The writes that call no model (requests,
  prompts, ticket sync, the generated entities) need the role and take no budget.
- **Secrets:** only `src/lib/config.ts` reads them, and nothing that runs in the browser
  imports it.
- **Untrusted text:** web pages and ticket text reach the model wrapped as data, not
  instructions (`src/lib/untrusted.ts`), and the web tools refuse private addresses.
- **What the assistant won't do:** invent a number it can't source, act for the company,
  or pass one person's details to another (`src/lib/system-prompt.ts`).
- **Writes outside WorkBot:** ticket tools are in the terminal only, write once per key,
  and wait for the person to confirm.
- **Cost:** every call is traced with tokens, dollars and time on `/admin/traces`; the
  hourly watch alerts on failures and spend; the agents stop at their budgets.
- **Quality:** `pnpm eval` scores each task on its production route, and `--gate` fails
  on a hard failure or a mean under 0.7.

## How it is built

Each change runs the same loop: a ticket, a branch, the code with its tests, a review and
checks, then a pull request a person merges.

1. **Issue:** `/issue` drafts a Linear ticket with acceptance criteria and invariants,
   approved before any code.
2. **Setup:** `/setup` makes the branch and adds the ticket to `docs/backlog.md`.
3. **Implement:** `/implement` writes the change and a test for each criterion and each
   invariant, runs the gate, then `/simplify`.
4. **Deliver:** `/deliver` opens the pull request, watches CI, runs one review round with
   the 4 reviewers (bugs, performance, security and the brief), then a security test and
   a usage test against the production build.

`/development-loop` chains the four. The gate is `pnpm check` (lint, format, types), the
unit tests, the build and the end-to-end tests, and CI runs the same. A person always
merges. Claude Code, Codex and OpenCode share the same guides, skills and rules
(`AGENTS.md`), and `pnpm test scripts` fails when they drift apart.

## What is not built yet

Each line is a known gap; the plan for each is in
[docs/architecture.md](architecture.md#proposed-backlog).

- **A second model provider:** an Anthropic outage stops every AI feature.
- **A circuit breaker:** nothing stops calling a service that keeps failing.
- **A response cache:** the same question asked twice costs two model calls.
- **A shared rate limit:** each server instance counts its own burst.
- **Sign-in:** no accounts, so anyone who can open `/admin/inbox` can approve or reject a
  document, and `/admin/traces` and `/admin/settings` are open.
- **Transcripts:** no server-side record of a conversation, for support or replay.
- **Sending messages:** reminders and alerts go to an outbox that nothing delivers yet.
- **A limit on wrong keys for the chat:** a wrong key there isn't counted against any
  budget.
