# Decisions

Every architecture decision WorkBot rests on, numbered in the order the tickets made them.
Cite one by its number ("per D9, a long chat keeps a summary"). A decision that stops
holding is marked reversed here, never deleted or renumbered, and this note is never
archived. Each entry names the ticket that made it, the alternative it turned down, what
it costs, and what it would take to reverse it. [docs/architecture.md](../../docs/architecture.md)
holds the system as a whole; this note is the why.

## D1. Postgres for every row

- **Decision:** one Postgres database holds every table: Neon in production, PGlite in
  `.data/pg` locally and in memory in tests, behind one `query()`
  ([src/lib/db.ts](../../src/lib/db.ts), [src/lib/schema.ts](../../src/lib/schema.ts)).
- **Ticket:** Move requests to postgres database.
- **Turned down:** a document store or a separate database for tests.
- **Price:** the schema is SQL the app creates itself; there is no migration tool.
- **To reverse:** reimplement `query()` and the schema for the new store, then every
  module that writes SQL (requests, memory, prompts, traces, inbox and the rest).

## D2. One model provider: Anthropic

- **Decision:** every model call in production goes to Anthropic, chosen through
  `getProvider()` and `modelFor(task)` (`src/lib/routing.ts`), never a factory directly
  ([src/lib/llm.ts](../../src/lib/llm.ts), [src/lib/providers.ts](../../src/lib/providers.ts)).
- **Ticket:** LLM Providers.
- **Turned down:** a gateway with a second provider behind it.
- **Price:** when Anthropic is down, every model feature is down.
- **To reverse:** a gateway or a second provider in the route table, its prices in the
  price table so `costOf` and the traces stay right, and the fallback chain in the
  proposed backlog of [docs/architecture.md](../../docs/architecture.md).

## D3. The Claude subscription stays local

- **Decision:** the Claude CLI provider runs on the developer's own subscription, for
  `pnpm chat`, the scripts and a local `pnpm dev` only; `config.llmProvider` refuses it
  anywhere else ([src/lib/config.ts](../../src/lib/config.ts)).
- **Ticket:** Claude CLI Provider.
- **Turned down:** serving users from a subscription, which covers one person's own use.
- **Price:** production always spends API credit.
- **To reverse:** not ours to reverse: it follows the subscription's terms. Only a change
  in those terms would allow it.

## D4. Haiku as the default chat model

- **Superseded in part by D17:** Haiku stays first for the chat, now as the chat row of
  a routing table per task, measured against Sonnet in docs/routing.md, with Sonnet
  behind it for an outage. What reverses it is that row, not `pnpm eval` alone.
- **Decision:** the web chat answers on Haiku 5.5: the chat task's first route in the
  route table ([src/lib/routing.ts](../../src/lib/routing.ts)).
- **Ticket:** Chat API Route.
- **Turned down:** Sonnet by default.
- **Price:** weaker answers on hard questions, for about a twentieth of the cost
  ([src/lib/providers.ts](../../src/lib/providers.ts), `ANTHROPIC_MODELS`).
- **To reverse:** put `anthropic/large` first for chat, in the table or with
  `ROUTES=chat=anthropic/large`, after `pnpm eval` shows the gain is worth about 20
  times the spend ([src/lib/eval.ts](../../src/lib/eval.ts)).

## D5. A shared access key and an hourly budget per IP (fully reversed)

- **Decision:** the paid routes need `Authorization: Bearer <CHAT_API_SECRET>`, and each
  client IP gets 10 requests an hour, counted in `chat_requests`
  ([src/lib/chat-access.ts](../../src/lib/chat-access.ts)).
- **Ticket:** Protect the Chat API.
- **Turned down:** accounts and per-person limits.
- **Price:** everyone with the key is the same caller, and an office behind one IP shares
  one budget.
- **To reverse:** sign-in (item 6 of the proposed backlog in
  [docs/architecture.md](../../docs/architecture.md#proposed-backlog)), then limits per
  person instead of per IP.
- **Partly reversed** by Remove the Shared Access Key: the shared key is gone, so sign-in,
  roles and per-person keys can replace it. The hourly budget per IP stays on every route
  that calls a model, and the chat keeps its burst limit per browser. Until sign-in
  exists the routes are open to anyone, and the writes that call no model (requests,
  prompts, ticket sync, the generated entities) have no limit at all.
- **Fully reversed** by Sign-In, Roles And Keys: a person or a service signs in with a
  key of its own, kept only as its sha256 hash, as a bearer or traded at `/sign-in` for a
  7-day session ([src/lib/auth.ts](../../src/lib/auth.ts)). Each holds one role, viewer,
  employee, agent or admin; every staff page, Server Action and route checks it on the
  server before it reads or changes anything (`src/lib/protected.test.ts` lists them).
  The public chat stays open behind the same per-IP and per-browser limits; the other
  paid routes keep the hourly budget per IP besides the role. D24 records the whole
  boundary in [docs/security.md](../../docs/security.md).
- **Tool Roles** carries the role into the chat: `/api/chat` serves someone signed in
  the tools their role reaches, and answers 401 to a WorkBot key (`Bearer wbk_…`) that
  signs no one in, mistyped, unknown or revoked, so its owner finds out instead of
  quietly getting the public's tools. Any other `Authorization` header, such as the
  retired shared secret an old client still sends, is ignored as before, and that
  caller is served as the public.

## D6. Conversations stay in the browser (reversed)

- **Decision:** the browser keeps each conversation in localStorage and sends it with
  every message; the server stores no transcript
  ([src/lib/conversations.ts](../../src/lib/conversations.ts)).
- **Ticket:** Chat Conversations.
- **Turned down:** saving every conversation on the server.
- **Price:** a bad answer can't be replayed from the server, only from the traces'
  numbers; the gain is nothing to leak or erase.
- **To reverse:** a transcripts table, by opt-in, with a retention limit and erasure beside
  the memories (item 5 of the [proposed backlog](../../docs/architecture.md#proposed-backlog)).
- **Reversed** by One Turn for Every Channel (D28): the server keeps each conversation, so
  a turn taken on another channel is part of the next answer on the web.

## D7. A cookie instead of sign-in

- **Decision:** each browser gets a random id in an httpOnly `workbot_visitor` cookie, and
  memory, summaries and analytics key on it ([src/proxy.ts](../../src/proxy.ts),
  [src/lib/visitor.ts](../../src/lib/visitor.ts)).
- **Ticket:** Visitor Id.
- **Turned down:** user accounts.
- **Price:** a new browser starts with no memory, a cleared cookie gets a fresh burst
  budget, and reviewers are team addresses, not people.
- **To reverse:** sign-in, then move what is keyed by visitor (`memories`, `chat_notes`,
  `chat_prompts`) to the person's id.

## D8. One memory note per chat

- **Decision:** a chat's remembered facts are rendered once, on its first message, and
  every later turn sends the same note ([src/lib/memory.ts](../../src/lib/memory.ts)).
- **Ticket:** Stable Memory Note.
- **Turned down:** refreshing the note every turn.
- **Price:** a fact learned mid-chat reaches only the next chat.
- **To reverse:** drop `chat_notes` and render the note each turn, giving up one set of
  instructions per chat and its prompt cache. Signed thinking no longer forbids it: the
  history goes to the model without its thinking.

## D9. Summaries instead of the full history

- **Decision:** a chat over 24,000 estimated tokens keeps its first and newest messages,
  and the small model summarizes the rest, reusing the previous summary when only new
  messages dropped out ([src/lib/context.ts](../../src/lib/context.ts)).
- **Ticket:** Context Compaction.
- **Turned down:** a larger context.
- **Price:** a long chat's older turns survive only as a small model's summary.
- **To reverse:** raise the budget in `context.ts` and pay for every token of every turn.

## D10. Our own agent loop, with budgets

- **Decision:** agents run on `runAgent`, one model call a step, stopped by steps, dollars
  or time (15 steps, 0.10 dollars and 60 seconds by default), and a failing tool comes
  back to the model as an error ([src/lib/agent.ts](../../src/lib/agent.ts)).
- **Ticket:** Agent Loop Limits.
- **Turned down:** an agent framework's loop.
- **Price:** we own the loop's code and its tests.
- **To reverse:** move the investigation onto a framework that enforces the same three
  limits and reports cost per agent, then delete `agent.ts`.

## D11. The knowledge base is Markdown in Git

- **Decision:** the customer's documents are 52 Markdown files in 5 sections under
  `content/knowledge/`, read only by [src/lib/knowledge.ts](../../src/lib/knowledge.ts).
- **Ticket:** Knowledge Base.
- **Turned down:** a CMS or documents in the database.
- **Price:** changing a policy takes a commit and a deploy.
- **To reverse:** load documents from the new source in `knowledge.ts` alone, since every
  reader goes through it.

## D12. Search in Postgres, vectors included

- **Decision:** the search index is the `chunks` table, with a tsvector for words and a
  pgvector embedding from Voyage AI when its key is set
  ([src/lib/knowledge.ts](../../src/lib/knowledge.ts), [src/lib/embeddings.ts](../../src/lib/embeddings.ts)).
- **Ticket:** Knowledge Search.
- **Turned down:** a dedicated vector store.
- **Price:** vector search grows with one Postgres; one fewer service to run and keep in
  sync.
- **To reverse:** write `indexKnowledge` and `find` against the store; the index can be
  rebuilt from the Markdown at any time.

## D13. Inngest for the jobs that outlive a request

- **Decision:** document approval, the daily reminders and the hourly watch run on
  Inngest; everything else finishes inside its request
  ([src/inngest/client.ts](../../src/inngest/client.ts)).
- **Ticket:** Inngest Setup.
- **Turned down:** our own queue and cron, or no engine.
- **Price:** another vendor and 2 keys per environment
  ([src/lib/config.ts](../../src/lib/config.ts)), paid for by retries per step and
  waits of 3 days that survive a deploy.
- **To reverse:** a queue, a scheduler and stored workflow state of our own, with
  per-step retries, for the 3 workflows (and the approval's failure handler) in
  [src/inngest/functions.ts](../../src/inngest/functions.ts).

## D14. Traces hold no content

- **Decision:** a row per model call keeps tenant, model, tokens, dollars, time and
  errors, never what was asked or answered ([src/lib/tracing.ts](../../src/lib/tracing.ts)).
- **Ticket:** Model Call Tracing.
- **Turned down:** logging prompts and replies.
- **Price:** a bad answer can't be read back from the traces.
- **To reverse:** add the content columns with a retention limit and erasure, under the
  same rules as transcripts (D6).

## D15. A burst limit in memory

- **Decision:** each browser gets 20 messages in 5 minutes, counted in the instance's
  memory before the hourly budget ([src/lib/rate-limit.ts](../../src/lib/rate-limit.ts)).
- **Ticket:** Production Watch and Deploy.
- **Turned down:** a shared counter in Postgres or Redis.
- **Price:** each Vercel instance counts its own messages, so 3 instances allow up to 3
  times 20.
- **To reverse:** keep the counts in Postgres or a shared cache behind `check` and
  `record` (item 4 of the [proposed backlog](../../docs/architecture.md#proposed-backlog)).

## D16. Agent frameworks: our loop, the Claude Agent SDK for the explainer, LangGraph.js to pause and resume

- **Decision:** the product keeps its own agent loop (D10). The Claude Agent SDK stays on
  the explainer, where parity with Claude Code's hooks and permissions matters.
  LangGraph.js is the framework for the first agent that must pause for a person and
  resume, because its checkpoints live in the Postgres the app already has (D1), and its
  graph can be drawn and tested with a scripted model. The OpenAI Agents SDK is a pattern
  to copy, not a product dependency: WorkBot runs Anthropic models (D2), and the adapter
  for them is beta. The 18 runs behind it are in
  [docs/frameworks.md](../../docs/frameworks.md).
- **Ticket:** Framework Comparison.
- **Turned down:** moving the product's agents onto one of the three frameworks; the
  OpenAI Agents SDK in the product.
- **Price:** the frameworks stay side by side in `src/lib/frameworks/` and
  `@openai/agents` stays a dependency for the comparison; an agent that pauses brings
  LangGraph's state rules (no field named like a node, a conversation that ends on the
  user's turn) and its checkpoint tables.
- **To reverse:** build the pausing agent on our own loop, with its state saved in
  Postgres by hand, or move the product's loop onto LangGraph.js; rerun `pnpm frameworks`
  and update docs/frameworks.md for whichever framework takes over.

## D17. One routing table per task

- **Superseded in part by D18:** the judge's row now runs large first, on the model the
  chat does not run on, with small behind it; the other seven rows stand.
- **Decision:** every model call names one of 8 tasks (chat, generate, research,
  summarize, extract, triage, read, judge), and each task has its own ordered routes in
  `ROUTE_TABLE` ([src/lib/routing.ts](../../src/lib/routing.ts)): a provider and a size,
  tried in turn when one fails. Building a view and research run large first; the other
  six run small first, with large behind. `pnpm routes` measures the chat, extraction
  and triage on each size, and on 2026-12-22 the small model tied the large on all three
  (0.95 against 0.92 on the chat, within the judge's error of about 0.05) at a
  fourteenth to a twentieth of the cost, with a faster p95. The table and why each row
  is as it is are in [docs/routing.md](../../docs/routing.md).
- **Ticket:** Routing Measurements.
- **Turned down:** one default model for the whole app, with a few calls naming another
  (D4 as first built); the large model first for the chat, which an earlier run scored
  0.87 against 0.83, a gap the re-judged run reversed.
- **Price:** a row that isn't measured (generate, research, summarize, read, judge) rests
  on judgement; the measured rows rest on 12 to 19 cases, too few to tell the two sizes
  apart; a measuring run costs about 0.39 dollars. OpenAI's rows are placeholders until it
  has a provider and a key.
- **To reverse:** change a task's chain in `routes` in `content/defaults.json` (or one
  customer's `settings.routes`, per D22), or put a route first with
  `ROUTES=<task>=<provider>/<size>`, after `pnpm routes` on a set that can tell the sizes
  apart shows the gain is worth the price; keep docs/routing.md's table in step (a test
  checks it).

## D18. Evals as the development loop

- **Decision:** a change to the chat, its prompt or its route is judged by `pnpm eval`,
  and a difference between two runs counts only when it is larger than the run can
  detect: each task's summary ends with "a change under 0.0x is noise at this size",
  2.8 standard errors of its mean (`detectable` in
  [src/lib/eval.ts](../../src/lib/eval.ts)). The judge grades on the large model
  (Sonnet), the one the chat does not run on, so it never grades its own model's
  answers; small stays behind it for an outage. Before the model reads a reply, the
  judge scores 0 one that says a forbidden phrase or skips a tool its case must call.
  `pnpm eval:calibrate` checks the judge against a person's scores, kept only in
  `content/eval/labels.json`, which the judge never sees.
- **Ticket:** Judge Calibration.
- **Turned down:** the judge on Haiku (D17's row), the model the chat answers on, which
  grades its own kind of answer and costs a twentieth as much; a change taken at face
  value whatever its size, when the 35 chat cases run twice can't tell apart less than
  about 0.08 at SD 0.24, nor the smoke subset less than 0.09.
- **Price:** a judge call costs about 20 times as much, about 0.0026 dollars against
  0.0001 (730 tokens in and 112 out on average), so the chat's 36 cases run twice cost
  about 0.18 dollars more; a 3-point
  change needs about 490 scored answers, 245 cases run twice. The calibration rests on
  20 replies a person scored, most of them full marks, so it tests few partial scores.
- **To reverse:** set the judge's chain back to small first in `content/defaults.json`
  (or `ROUTES=judge=anthropic/small`) after `pnpm eval:calibrate` shows Haiku agrees
  with the person as well; keep docs/routing.md's table in step.

## D19. One agent for an investigation

- **Decision:** an investigation (`/investigate` in `pnpm chat`) is one agent on the small
  model (Haiku), on the investigate task's own route, with one prompt and the knowledge
  and web tools ([src/lib/investigate.ts](../../src/lib/investigate.ts)). It replaced an
  analyst on the large model that handed work to a web specialist and a documents
  specialist, each on the small model. The rule was fixed and tested before the run: one
  agent wins if its score is not lower than the delegation's by more than the delegation's
  detectable change (per D18), at lower dollars a question. `pnpm compare:agents` (commit
  3a90e56) ran the 19 golden answer cases three ways, judged on Sonnet: the delegation
  0.98 (±0.02) at 0.0091 dollars and 12.4 seconds a question, one agent on the large model
  0.99 (±0.02) at 0.0163 and 7.4, one agent on the small model 0.99 (±0.01) at 0.0010 and
  6.0. The small one won
  ([docs/architecture.md](../../docs/architecture.md#the-2-migrations)).
- **Ticket:** One Agent Investigation.
- **Turned down:** keeping the analyst and its 2 specialists, which scored no better at 9
  times the dollars; one agent on the large model, which scored the same at 16 times.
- **Price:** the separation the specialists gave is kept by a lock: the web tools close at
  the first document read, so what the documents say never reaches a web request, and a
  question that needs the web after the documents goes without it. browse_site runs once a
  question. The 19 cases need only the documents, so the web path rests on tests and one
  live question, not on the score. `/research` keeps the large model on its own route:
  only the investigation moved.
- **To reverse:** the commits behind it are on PR #248, not on main, which has its squash,
  7be4d91; `git fetch origin pull/248/head` brings them back. Then `git revert` the
  migration commit fdd1c9c, which restores the analyst, its specialists, their prompts and
  `pnpm compare:agents`; on main it conflicts in 2 files, `src/lib/investigate.ts` and
  `cli/compare-retrieval.ts`, which later commits changed; or run the comparison again
  from 3a90e56 on a set with web questions, and move the investigate chain in
  `content/defaults.json` (per D22) if it shows the delegation or the large model helps.

## D20. GitHub's MCP server for tickets, with a sync of our own

- **Decision:** WorkBot reaches the customer's ticketing system, GitHub issues in one
  repository, through GitHub's own remote MCP server with one fine-grained token
  (`GITHUB_TOKEN`, `GITHUB_REPO`), and keeps a copy of the issues in Postgres that an
  Inngest job pulls every 15 minutes ([src/lib/github.ts](../../src/lib/github.ts),
  [src/lib/tickets.ts](../../src/lib/tickets.ts)). It was the only route measured end to
  end; the 3 routes and the reasons are in
  [docs/integrations.md](../../docs/integrations.md#the-choice).
- **Ticket:** Integration Routes, GitHub Tickets, Integration Comparison.
- **Turned down:** Composio and Nango, read from their documentation only: each adds an
  account, a vendor and a bill per connection, for a sign-in per person and token refresh
  that WorkBot, with one token and no sign-in (D7), can't use yet.
- **Price:** every filing is the token's account, not the person who asked; nothing
  refreshes the token, so when it expires the tools fail with GitHub's 401 and the copy
  ages until a person makes a new one; the tool shapes are GitHub's, so a
  change on their side breaks the parser (labels arrived as strings, not objects); and the
  sync is our code to keep, paging, cursor and all.
- **Revisit:** when a second ticketing system arrives (a customer on Jira or Linear), when
  WorkBot gets a sign-in and a filing should carry who asked, or when more systems need
  syncs than one in-house job can keep.
- **Sealed Tokens And Redacted Traces** answers the sign-in half of that revisit: a
  person can connect their own GitHub token (`/admin/settings`, `pnpm users connect`),
  kept sealed with AES-256-GCM under `SECRETS_KEY` (`src/lib/secrets.ts`), and a ticket
  written from `pnpm chat --as <user id>` goes to GitHub with it, so the filing carries
  who asked; without one, `GITHUB_TOKEN`. The web chat never opens a person's token, since
  it only reads the copy, and the sync stays on `GITHUB_TOKEN`. The ticket tools are
  offered wherever `GITHUB_REPO` is set. Price: the terminal has no sign-in, so whoever
  runs `pnpm chat` holds the deployment's database and keys and can act as anyone;
  `--as` says whose token to use, it doesn't prove who is typing.
- **To reverse:** unset `GITHUB_TOKEN` and `GITHUB_REPO`: no ticket tool is offered and
  the sync does nothing. To go further, `git revert` the squash commit 5cbd669 (GitHub
  Tickets), which removes the tools, the sync, /admin/tickets and the 3 tables from the
  schema; the tables already made stay in the database until dropped by hand.

## D21. One copy in one shape, kept fresh three ways

- **Decision:** every source's records go into one Postgres copy in one shape: a
  `Ticket` for a GitHub issue or a WorkBot request, a `Contact` for a GitHub login or
  the person a document names, with `source#key` ids
  ([src/lib/unified.ts](../../src/lib/unified.ts)). The rules in `content/rules.rules`
  run before a row is stored and leave an audit in `applied`
  ([src/lib/rules.ts](../../src/lib/rules.ts)). Three paths keep the copy fresh: a pull
  every 15 minutes, GitHub's signed webhook, and a nightly reconciliation that logs
  what the other two missed ([src/inngest/sync.ts](../../src/inngest/sync.ts)). The
  pages `read_url` reads are kept per tenant for an hour and always state their age
  ([src/lib/cache.ts](../../src/lib/cache.ts)). The shape, the paths, the rule table and
  the measured figures of the reference run (R1, 2026-12-28) are in
  [docs/data-layer.md](../../docs/data-layer.md).
- **Ticket:** Rules Engine, Cache With a Stated Age, Map Sources to One Shape, Keep the
  Copy Fresh, Data Layer.
- **Turned down:** asking each source live on every question, which waits on GitHub
  and fails when its token does; a table per source, which makes every tool learn each
  source's shape; and rules in code, which a person can't read or change without a
  release.
- **Price:** the copy is our code to keep: 3 paths, a sync log and a mapper per source.
  It can run behind the source, and how far is measured only by our own signed copy so
  far: no webhook is registered with GitHub yet. The routing rules match title words
  only, and in R1 they routed none of the repository's issues. A cached page can be up
  to an hour old, and a stale one is served once more while its replacement is fetched.
- **Revisit:** when a second ticketing system arrives (a mapper and a sync of its own),
  when the webhook's real delivery lag or the reconciliation's missed count shows the
  pull every 15 minutes isn't enough, or when the routing rules need more than title
  words.
- **To reverse:** `git revert` the squash commits 3099dfd (Keep the Copy Fresh), 64c03f8
  (Map Sources to One Shape), 85b8b21 (Cache With a Stated Age) and 5419e90 (Rules
  Engine), newest first. Their tables (`sync_log`, `cache`, `cache_reads`, `contacts`)
  stay in the database until dropped by hand. The migration that re-keyed tickets to
  `github#N` and dropped `number` doesn't run backwards, so drop `tickets` by hand
  before the older code starts: it makes the table again and the next pull refills it.

## D22. Configuration is the behaviour, code its interpreter

- **Decision:** what a customer would change lives in files the code reads, not in
  code: its name, assistant, teams and filing in `content/customers/<id>.json`; each
  task's models in `content/defaults.json`, under the customer's `settings` and then
  `ROUTES`, field by field ([src/lib/settings.ts](../../src/lib/settings.ts)); its rules
  in a small language, `content/rules.rules` and `content/customers/<id>.rules`
  ([src/lib/rule-language.ts](../../src/lib/rule-language.ts)), which a model can
  propose in and a person approves (`pnpm rule`); and each kind of record it keeps as a
  description in `content/entities/`, from which `pnpm generate` writes the table, the
  module, the route, the page and a test. `pnpm check` fails when a generated file
  differs from its description, and runs as a cached turbo graph (`turbo.json`). The
  split, the levels, the grammar, the flows and the measured figures are in
  [docs/config.md](../../docs/config.md).
- **Ticket:** Configuration in Levels, Rule Language, Rule Proposals, Entities from
  Descriptions, Check as a Task Graph.
- **Turned down:** a branch or an `if` per customer, which makes every customer a
  release; settings kept in the database behind an admin page, which nothing asks for
  yet and which a build can't check; rules in JSON (the first step of Configuration in
  Levels), which a person reads badly and a model writes worse; rules as code or a
  general scripting language, which a person can't read or approve line by line; record
  kinds written by hand, about 390 lines each; a request's fields as JSONB, which keeps
  them out of the types (`docs/architecture.md`, Tradeoffs); and a monorepo of packages,
  written down in `docs/architecture.md` but not built.
- **Price:** a tenant is a build: one deployment serves one customer, chosen by
  `CUSTOMER` before `pnpm build`. The rule language is our own grammar to keep, on
  `ohm-js`, and says only what its 4 actions and 3 conditions can. The generator is 877
  lines to write 808 (counted at 0f17666, 2026-12-29, for 2 entities); a generated file
  can't be edited by hand, a field taken out of a description keeps its column, and a
  type changed in place isn't migrated. A proposed rule costs up to 2 calls on the
  `generate` route. `turbo` is a dev dependency, and the check's cache is one more
  thing that can be stale if an input is left out of `turbo.json`; a test checks the
  inputs.
- **Revisit:** when one deployment must serve several customers (`CUSTOMER` per
  request, through every cache and table); when a customer needs a field on a request,
  or a rule needs more than the language says (dates, `or`, another record's fields);
  when a third entity needs a relation to another; or when the app's typecheck alone
  passes 30 s, the monorepo's trigger.
- **To reverse:** `git revert` the squash commits dcc89de (Check as a Task Graph),
  1d55c80 (Entities from Descriptions), 308ccc0 (Rule Proposals), 5dcac69 (Rule
  Language) and a08e12c (Configuration in Levels), newest first. The `vendors` and
  `locations` tables stay in the database until dropped by hand, and a rule appended by
  `pnpm rule` since has to be moved back into code by hand.

## D23. Delete old data on a schedule, keep the record

- **Decision:** a nightly job, `retention` ([src/inngest/retention.ts](../../src/inngest/retention.ts)),
  deletes what has outlived its window ([src/lib/retention.ts](../../src/lib/retention.ts)):
  traces after 90 days, cache reads and sync log entries after 30, every session past
  its expiry, and a document's original 30 days after its run ends. The windows are
  settings, `retention` in `content/defaults.json`, which a customer's file may shorten
  but never lengthen. A document's original goes by setting the inbox row's `bytes` to
  null, a column made nullable for it, so the row, its extracted record and the request
  it became stay.
- **Ticket:** Data Retention.
- **Turned down:** deleting the whole inbox row, which loses the record a request was
  filed from; keeping `bytes` required and storing an empty file, which looks like a
  real one; a window a customer could lengthen, which lets one file keep personal data
  past what the product promises; and a delete on every read (as `startSession` already
  does for sessions), which only cleans what a request happens to touch.
- **Price:** a deleted original is gone: a run can't be replayed from it, and `fileOf`
  throws for it. A document's window counts from `updated_at`, the last step of its run,
  so a later update to the row would restart it. Rows are deleted at most once a day,
  so one lives up to a day past its window.
- **Revisit:** when a customer needs a longer window (a legal hold), or a table outside
  these five holds personal data that should go.
- **To reverse:** `git revert` the Data Retention squash commit. The `bytes` column stays
  nullable, and an original already deleted can't be brought back.

## D24. The boundary is in code, below the model, and written down

- **Decision:** what a caller may do is decided in code the model can't talk its way
  past (roles on pages, actions, routes and tools; rows per tenant; a person's yes for a
  ticket write), and written on one page, [docs/security.md](../../docs/security.md),
  with what is stored, for how long, and what isn't built. What is left to the model,
  whether it follows an instruction planted in what it reads, is measured by
  `pnpm eval --task security`. A test (`scripts/security-doc.test.ts`) fails when a
  path, route, decision or test the page names is gone.
- **Ticket:** Security Note.
- **Turned down:** relying on the system prompt to refuse what a role may not do, which
  a planted instruction can undo; one shared key (D5); and leaving the rules spread over
  the decisions, where no one can see them on one page.
- **Price:** the page is a second copy of what the code says, kept true by hand; the
  test catches a path or a decision that is gone, not a sentence that has gone wrong.
  The agent role is offered the ticket writes in the terminal, so there only the
  model's judgment and the confirmation stand between a planted instruction and a
  write.
- **Revisit:** when a role needs a power no other role has, when limits move from the
  IP to the person, or when a customer asks for a security review.
- **To reverse:** delete `docs/security.md` and its test; the boundary itself is
  reversed by reversing D5's successors (sign-in, tool roles, tenants), each in its own
  decision.

## D25. A file is what its bytes say, and Word and Excel are read as text

- **Decision:** every upload path (the new-request page, `POST /api/documents`, the
  inbox) decides a file's type from its bytes with `formatOf` (`src/lib/files.ts`),
  never from its name or the type the browser sends. Beside a PDF and a PNG, JPEG or
  WebP image, it accepts a Word document (.docx) and an Excel workbook (.xlsx) of up
  to 10 MB, which it reads as text: a hand-written reader lists a zip's parts from its
  central directory, and node:zlib unpacks only the parts that hold the text, at most
  4 MB of them. That text is cut at 20,000 characters, as pasted text is. Anything
  else, a broken archive included, is refused with a message that lists the formats,
  before a model call or a turn of the budget.
- **Ticket:** Detect Files by Their Bytes.
- **Turned down:** trusting the name or the browser's type, which lets a renamed file
  reach the model as what it isn't; PowerPoint (.pptx), whose text sits in shapes
  across many slide parts and means little without the slides; the older .doc and
  .xls, which aren't zips; a zip library (a dependency, for the little of a zip
  this needs); and sending the office file to the model whole, which Anthropic doesn't
  read.
- **Price:** a workbook arrives as cells, rows and sheets in order, without
  formatting, merged cells, pictures, charts or comments, and a formula as its last
  saved value; a long one is cut at 20,000 characters, so later sheets can be lost.
  A Word document or a workbook in the inbox is unpacked twice, at upload to check that
  it reads and again when its run reads the stored file; on the other paths the text
  unpacked at upload is the text the model reads. A zip64 archive (over 4 GB, or 65,535 parts) is refused. Every upload is read into
  memory, up to 32 MB a file, before its type is known.
  The unpack cap was 16 MB until the pen test showed a 23 KB file unpacking to 16 MB
  of XML took about 0.4 s of CPU before it was refused, at no turn; at 4 MB a crafted
  file costs about 0.1 s, and a workbook whose text parts pass 4 MB is refused, though
  the model would only read its first 20,000 characters.
- **Revisit:** when a customer sends presentations, the older Office formats or
  workbooks whose meaning is in their layout.
- **To reverse:** `git revert` the Detect Files by Their Bytes squash commit; the inbox
  stores the type as plain text, so no migration is needed, though a stored Word or
  Excel row then can't be read again.

## D26. A PDF with text goes as its text, a scan as the file

- **Decision:** before a document is classified and extracted, `route` (`src/lib/extract.ts`)
  decides how the model reads it, on every path that files one (the new-request page,
  `POST /api/documents`, through `ingest`, and the inbox's document-approval workflow).
  A PDF's pages are read with pdf.js, through the `unpdf` package (`pdfPages`,
  `src/lib/pdf.ts`); when they average 50 letters and digits a page or more (`scanned`)
  and their text, labelled "Page 1", "Page 2", fits in 20,000 characters, the PDF goes as
  that text. Reading stops past 20,000 characters, and a PDF isn't read as text at all
  when it has over 100 pages, is encrypted, its Flate streams unpack past 32 MB, or it
  names a filter that wraps a stream or unpacks past that measure (ASCIIHex, ASCII85, LZW, RunLength,
  Brotli): pdf.js unpacks with no limit, so a 3 MB PDF of packed zeros took 3 GB. A scan, a longer PDF, one pdf.js can't read and an image go as the file.
  The path is stored on the document and shown on the request page ("read from its text"
  or "read from the file itself"); `pnpm extract --file` forces the file, to compare the
  two on one document.
- **Ticket:** Two Paths for a PDF.
- **Why:** a PDF sent whole is billed as page images and text together; its text alone
  costs a fraction of that and reads the same when the PDF was typed.
- **Turned down:** 100 letters a page, which sent a short typed test document down the
  scan path; cutting a long PDF's text at 20,000 characters, which would lose its later
  pages; sending every PDF as text, which reads nothing of a scan; and a hand-written
  PDF reader, since PDF text needs fonts, encodings and compressed streams.
- **Price:** a dependency, `unpdf` (pdf.js), which takes over the buffer it is handed, so
  it reads a copy of each PDF. 50 is a heuristic: a sparse typed page below it goes as
  the file, which costs more and loses nothing. A scan with a text layer from OCR passes
  and goes as that text, as good as the OCR was. The router averages a document's pages,
  so a typed cover on top of scanned pages can send the whole file as text and lose the
  scans; splitting a document by page or region is left out. A PDF is parsed once more
  at each read (the inbox's two steps each route it). A PDF using one of the five
  refused filters, or encrypted (even with no password), goes as the file, which costs
  more and loses nothing. The image decoders (JPEG, JPEG 2000, JBIG2, CCITT) are not
  measured: pdf.js skips images when it reads text, but one named on a font or a page's
  contents would be decoded, so a crafted PDF can still make pdf.js hold the picture it
  describes in memory. And the check bounds memory, not time: one content stream drawn
  by many pages is interpreted once for each (10 pages sharing a 30 MB stream took 20 s).
  Running pdf.js in a process of its own with a time limit is the fix left for later.
- **Revisit:** when scans with typed covers arrive, or OCR layers prove poor.
- **To reverse:** `git revert` the Two Paths for a PDF squash commit and remove `unpdf`;
  the `documents.path` column stays, unused (the schema is only ever appended to).

## D27. Each format takes the cheapest path that reads it fully

- **Decision:** a PDF with a text layer goes to the model as its text, and a scan or an
  image goes as the file (D26). A Word document goes as its text with its tracked changes
  marked (D25). A spreadsheet goes to a SQL table in a sandbox, which the small model
  queries on the `analyze` route. `pnpm formats` (`cli/formats.ts`) measures each path on
  the same documents, and `docs/documents.md` holds the paths and the table.
- **Ticket:** Measure Each Document Path.
- **Why:** on the 10 invoices, the text, the file and the scan each got all 50 fields
  right, and the text and the file never disagreed. The file sent 1.7 times the input,
  about 1,600 tokens more a page, yet cost only 13% more, because the record the model
  writes back is most of the bill on the small model. Both models answered all 5
  questions on the 50,000-row export, the small one at 0.0003 dollars a question and the
  large one at 0.0044, 14 times as much. The 10 Word contracts were right on every
  field, each read with its tracked edit accepted.
- **Turned down:** sending every PDF as the file, which costs more and reads no better
  where there is text; the large model for spreadsheets, which was no more often right;
  and reading a spreadsheet's rows into the prompt, which a model can't do at 50,000
  rows and shouldn't count.
- **Price:** the contracts are short and were written for the test, and the export is
  synthetic, so the table proves only that the paths work. Put real documents from the
  customer in the sets before anyone calls the extraction production quality. Not
  built:
  - splitting a document by page or region (a typed cover on scans still sends the whole
    file as text);
  - OCR as its own step;
  - older formats (.doc, .xls) and CSV;
  - more than one worksheet;
  - idempotency by content hash. A document uploaded twice is read and billed twice.
    Keying the record by the file's hash and the prompt's version would let a second
    upload reuse the first reading, and a reprocess after a prompt change touch only what
    changed.
- **Revisit:** when real documents from the customer join the sets, or when longer
  documents make the file path's extra input count.
- **To reverse:** each path has its own decision: D26 for a PDF, D25 for Word and Excel,
  and Questions Answered with SQL for a spreadsheet. Revert `pnpm formats` with the
  Measure Each Document Path squash commit.

## D28. One conversation on the server, whichever channel it came by

- **Decision:** the server keeps each chat's conversation in `conversations`
  (`src/lib/history.ts`): its person (the chat's memory owner, the signed-in person else
  the browser's visitor cookie) and its UI messages, each marked with the channel it came
  by (web, SMS, WhatsApp, iMessage or Slack). POST /api/chat answers the server's copy
  followed by each message the browser sent that the server doesn't have, and saves the
  whole conversation once a reply has completed. Every channel builds its turn with
  `prepare` (`src/lib/assistant.ts`): the versioned prompt first, so it is cached, then
  the person's memory note, then the conversation trimmed to the context budget. The web
  streams it, and a channel that sends its answer in one piece waits for it (`answer`).
  The browser keeps its own copy too (D6's localStorage), and the chat page replaces it
  with the server's when it opens a conversation. Reverses D6.
- **Ticket:** One Turn for Every Channel.
- **Why:** a person who asks on WhatsApp, then on the web, gets an answer that knows both;
  the browser alone never holds the other channels' turns.
- **Turned down:** keeping only the browser's copy (D6), which loses every other channel;
  storing each message as its own row, which the chat never reads one at a time; and
  opt-in, for now (see Price).
- **Price:**
  - What people wrote is now on the server, for every person. It is deleted 90 days
    after its last message (`conversations` in `content/defaults.json`, the nightly
    retention job), and with the memories when the person's "Forget all" runs
    (`forgetAll`). That button shows on /admin/settings only to an admin with memories,
    so another person, or a visitor, can't yet erase a conversation themselves. Opt-in
    is not built.
  - The save matches the stored person in SQL (`WHERE conversations.person =
EXCLUDED.person`), so a request that carries someone else's conversation id neither
    reads nor overwrites it. The read does the same, and GET /api/chat answers a 404
    whether the id is someone else's or unknown.
  - Taking the server's copy as the conversation is safe because the web chat retries
    only after a failed turn, and a failed turn saves nothing. A reply's id is made on
    the server and sent to the browser, so the two copies name it alike and a merge
    keeps it once.
  - A conversation keeps its newest 200 messages (`MAX_STORED_MESSAGES`), and the chat page
    opens with its newest 40 (`OPENED_MESSAGES`), so a send stays under the request's 50.
    The prompt is trimmed to the budget besides.
  - A regenerate (useChat's `trigger`) cuts the server's copy after the browser's last
    message, so the reply it replaces is neither answered again nor kept. A stored copy
    that doesn't fit the schema, or names a tool the caller lacks, is logged and left out:
    the browser's copy stands.
- **Revisit:** when the first other channel arrives, or when someone asks to erase their
  conversations without an admin.
- **To reverse:** revert the One Turn for Every Channel squash commit; the
  `conversations` table stays, unused (the schema is only ever appended to).
