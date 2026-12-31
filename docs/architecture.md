# WorkBot architecture

WorkBot is two deployables on Vercel: the Next.js app, with a single Postgres
database, and `workbot-site`, a one-page public site with no database. The app has three
ways in: the web app, the terminal and the API. Every setting reaches the code through
`src/lib/config.ts`, and the coding CLIs reach the database and PostHog through 2 MCP
servers of their own. One provider, Anthropic, answers every model call
in production, and Inngest runs the jobs that outlive a request. This page is the source:
the diagram below is the Mermaid block itself, which GitHub draws in place.

Every number here comes from the code, or from the command named beside it (the Score's
counts). Read these four files beside the page:

| Claim                                       | Source                 |
| ------------------------------------------- | ---------------------- |
| Agent step, dollar and time limits          | `src/lib/agent.ts`     |
| Tables and what each row holds              | `src/lib/schema.ts`    |
| Tools and which caller gets which set       | `src/lib/tools.ts`     |
| Model prices, retries, the tool-round limit | `src/lib/providers.ts` |

## System

```mermaid
flowchart LR
  subgraph entry["Entry points"]
    web["Web app<br/>pages, chat, voice, inbox, admin"]
    term["Terminal<br/>pnpm chat, explain, eval, eval:calibrate, eval:generate,<br/>scrape, browse, extract, extract:eval, formats, video,<br/>compare:retrieval, frameworks, routes,<br/>rule, users, generate, knowledge:index"]
    api["API clients<br/>/api/chat (open), generate, requests, intake,<br/>documents, voice (a key and a role)"]
    visitor["Public visitors"]
    clis["Coding CLIs<br/>Claude Code, Codex, OpenCode"]
  end

  envs[".env.local locally,<br/>Vercel env vars in production"]

  subgraph app["WorkBot app: Next.js on Vercel"]
    proxy["proxy.ts<br/>visitor cookie"]
    routes["Pages, Server Actions,<br/>route handlers"]
    guard["Guards<br/>20 per 5 min per browser,<br/>10 an hour per IP"]
    lib["src/lib<br/>chat, agents, tools, extraction,<br/>memory, prompts, tracing"]
    inn["/api/inngest<br/>document-approval, reminders, watch"]
    cfg["src/lib/config.ts<br/>the only reader of process.env,<br/>validates every variable"]
  end

  subgraph site["workbot-site: second Next.js app on Vercel, port 3001 locally"]
    sitepage["One public page<br/>no database, no model calls"]
  end

  subgraph mcp["MCP servers for the coding CLIs (.mcp.json)"]
    mcpdb["workbot-database<br/>pnpm mcp:database: read-only query, schema, describe-table"]
    mcpph["workbot-posthog<br/>pnpm mcp:posthog: get-events, check-event-fired"]
  end

  engine["Inngest Cloud<br/>workflow engine: events, cron, retries, waits"]
  db[("Postgres + pgvector<br/>Neon in production,<br/>PGlite locally and in tests")]

  subgraph models["Models"]
    anthropic["Anthropic API<br/>Haiku 5.5, Sonnet 5.5, Opus 5.5"]
    local["Local only<br/>Claude Code sign-in, Ollama"]
  end

  subgraph outside["Outside services"]
    voyage["Voyage AI<br/>embeddings"]
    brave["Brave Search"]
    posthog["PostHog<br/>analytics"]
    pages["Public web pages<br/>read_url, scrape, Chrome"]
  end

  web --> proxy --> routes
  api --> routes
  routes --> guard --> lib
  term --> lib
  lib --> db
  lib --> anthropic
  term --> local
  lib --> voyage
  lib --> brave
  lib --> pages
  web --> posthog
  routes -- "send events" --> engine
  engine -- "signed calls, one per step" --> inn
  inn --> lib
  envs --> cfg --> lib
  visitor --> sitepage
  clis --> mcpdb --> db
  clis --> mcpph --> posthog
  envs -. "read by the MCP servers themselves" .-> mcp
```

## Agents

Each row is one kind of model use. Every call in the app and the CLIs names its task, and
its chain of routes, from the settings (`content/defaults.json`, the customer's
`settings` and `ROUTES`, per D22), picks its model in `src/lib/routing.ts`: "small" is `anthropic/small`,
Haiku 5.5, and "large" is `anthropic/large`, Sonnet 5.5. The chat, summaries, extraction,
triage, reading and the investigation run small first; generation, research and the eval
judge run large first. `ROUTES` (`task=provider/size` pairs) puts another route first for a task. Not
routed: the explainer on the Claude Agent SDK and the framework comparison.

| Agent                                               | Pattern                                                  | Model                                                                                   | Tools                                                                                                                                                                                                                      | What ends a run                                                                                      |
| --------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Web chat                                            | Tool loop, streamed                                      | Chat model                                                                              | `toolsFor` the caller's role: the public gets find, ls, cat, grep over faq and policies, calculator and read_url; a viewer the same over all 5 sections, save_note, find_contact, find_ticket; an employee adds web_search | A text answer, or 8 tool rounds (`MAX_TOOL_ROUNDS`), 4,000 output tokens a step; the visitor leaving |
| Terminal chat (`pnpm chat`)                         | Tool loop                                                | Haiku 5.5 unless `--model`                                                              | `toolsFor` an admin (`asOperator`): find, ls, cat, grep over all 5 sections; calculator, read_url, save_note, find_contact, web_search with a Brave key, the ticket tools with GitHub set                                  | A text answer, or 8 tool rounds then a final answer with tools off                                   |
| `runAgent` (the agents' loop)                       | Agent loop with budgets                                  | Whichever it is given                                                                   | Whichever it is given, plus `done`                                                                                                                                                                                         | An answer or `done`; else 15 steps, 0.10 dollars or 60 seconds (`DEFAULT_LIMITS`)                    |
| Investigation (`/investigate`)                      | Agent loop with budgets                                  | Small                                                                                   | find, ls, cat, grep over every section; read_url, browse_site (once a question) and web_search with a key, until the first document is read; save_finding                                                                  | `write_report`; else 20 steps, 0.50 dollars or 300 seconds                                           |
| Browser agent                                       | Computer use, one action a step                          | Small (Haiku 5.5)                                                                       | click, type, press, scroll, wait, goto, done, give_up on a screenshot                                                                                                                                                      | done or give_up; else 15 steps (8 inside browse_site)                                                |
| Claude researcher (`pnpm frameworks --only claude`) | Single agent loop on the Claude Agent SDK                | Haiku 5.5, on ANTHROPIC_API_KEY                                                         | search, read_url, save_finding, write_report from an in-process MCP server; no built-in tool                                                                                                                               | The SDK's success; else 10 turns (`maxTurns`), a failure                                             |
| OpenAI researcher (`pnpm frameworks --only openai`) | Handoff: Researcher to Writer, behind an input guardrail | Haiku 5.5 through the AI SDK adapter                                                    | Researcher: search, read_url, save_finding, transfer_to_writer; Writer: write_report                                                                                                                                       | write_report; a topic outside the remit before any call; else 10 model calls, a failure              |
| LangGraph researcher (`pnpm frameworks`)            | Graph with checkpoints: plan, research ⇄ tools, write    | Haiku 5.5                                                                               | search, read_url, save_finding, write_report over the knowledge base                                                                                                                                                       | A report; else 10 model calls (`MAX_STEPS`), the last a forced write_report                          |
| Research chain (`/research`)                        | Prompt chain                                             | Plan on Haiku, extract and write on Sonnet                                              | Policies and web search, called by code, not the model                                                                                                                                                                     | The last step; a fixed number of calls                                                               |
| Explainer (`pnpm explain`)                          | Orchestrator plus evaluator–optimizer                    | Orchestrator and researcher on Haiku, writer and editor on Sonnet (Claude Code sign-in) | Researcher: find, ls, cat, grep; writer and editor: none                                                                                                                                                                   | APPROVED, or NOT APPROVED after 2 revisions; else 24 turns, 0.50 dollars or 5 minutes                |
| Document approval                                   | Durable workflow, human in the loop                      | Small                                                                                   | None: classify, then extract                                                                                                                                                                                               | Stored, rejected, expired after 3 days, or failed after 3 retries a step                             |
| Intake, voice, generated views                      | Single call, structured output                           | Small (generated views: chat model)                                                     | None                                                                                                                                                                                                                       | One reply, checked by its schema                                                                     |
| Memory, summary, eval judge                         | Single call on the side                                  | Small                                                                                   | None                                                                                                                                                                                                                       | One reply                                                                                            |

**Why each pattern is the smallest that works.** The single call covers a job that has its
whole input up front and a schema for its output: triage, a voice turn, a fact to remember, a
grade. A loop there would only add cost. The tool loop is for a question whose answer depends
on what the first search finds, so the model picks the next step; 8 rounds is enough for
search, read, then answer. The prompt chain covers research, where the steps are always the
same (plan, extract, write), so code orders them and no model decides. An investigation mixes
two sources that must not cross, so its one agent loses the web at its first document read:
what the documents say never reaches a web request. An analyst with two specialists did
that job until `pnpm compare:agents` scored one agent on the small model as well, for a
ninth of the dollars (see Score). The explainer adds an editor because a reply must
pass a check before it goes out, and 2 revisions bound the loop. Document approval is the
only job that waits days for a person and must survive a deploy, so it runs on a
workflow engine, beside two scheduled jobs (the daily reminders and the hourly watch);
everything else finishes inside its request.

## Data

1. **Postgres holds every row**, 31 tables in `src/lib/schema.ts`: `requests`, `notes`, `recordings`, `documents`, `inbox`, `notifications` and `prompts` are the work; `sheets` holds the spreadsheets an agent uploaded, each with its typed columns and its Total check; `tickets` holds every source's tickets in one shape (the copy of the customer's GitHub issues and WorkBot's own requests), `syncs` the last pull, `sync_log` each change's lag in seconds and each nightly reconciliation, and `filings` the writes to GitHub, one per key; `contacts` holds the people from GitHub logins and the documents WorkBot read; `memories`, `chat_notes` and `chat_prompts` are per-chat state, and `conversations` each chat's messages as every channel left them (`src/lib/history.ts`), each marked with the channel it came by, `channels` each sender on SMS, WhatsApp, iMessage or Slack with the person and conversation it continues, and `link_codes` the codes that link one, kept only as their SHA-256 (`src/lib/channels.ts`), and `outbound` each reply sent by SMS or WhatsApp through Twilio, with where it stands (`src/lib/outbound.ts`), and `chat_state` the Slack bot's thread subscriptions, locks, queues and cached values, the Chat SDK's state over WorkBot's own database (`src/lib/chat-state.ts`); `chat_requests` and `traces` are limits and cost; `cache` holds fetched values per tenant, and `cache_reads` logs each read of it; `users`, `keys` and `sessions` say who may sign in, keeping keys and session tokens only as their sha256 hashes, and `credentials` the GitHub tokens people connect, sealed with AES-256-GCM (`src/lib/secrets.ts`); `vendors` and `locations` are generated from their descriptions in `content/entities/` (`pnpm generate`).
2. **One copy in one shape** (D21): every source's tickets and contacts go through the mappers in `src/lib/unified.ts` and the rules in `content/rules.rules` and the customer's own before they are stored, and the copy is kept fresh by a pull every 15 minutes, GitHub's signed webhook and a nightly reconciliation. [docs/data-layer.md](data-layer.md) has the shape, the paths, the rule table, the cache, and the measured figures of the reference run (R1, 2026-12-28).
3. **The knowledge base lives in Git** as 52 Markdown files; the `chunks` table (`CHUNKS_SCHEMA`, applied after the schema and skipped when the server has no pgvector, so the rest of the app runs there) is an index of them that can be rebuilt.
4. **No chat transcript is stored.** The browser keeps the conversation and sends it with each message; the server keeps only facts about the visitor (`memories`, erasable at /admin/settings) and each chat's memory note and prompt version.
5. **Traces hold no content**, only the caller, model, tokens, dollars, time and errors, so watching cost never copies what people wrote; analytics events go to PostHog under ids.
6. **Each row belongs to one customer.** Every table has a `tenant` column, the customer whose deployment wrote the row (`CUSTOMER`), part of every natural key, and row-level security forced on every table: the owner applies the schema, the app queries as `workbot_app` with `app.tenant` set, and sees and writes only that customer's rows; with no tenant it sees and writes nothing. This holds against the app's own queries, not against someone with the owner's credentials, nor against SQL the app is tricked into running, which could step back to the owner (`RESET ROLE`) or set `app.tenant`.
7. **Uploaded files stay only in the inbox and the sheets**: an `inbox` row keeps a document's bytes for the workflow, and a `sheets` row an uploaded spreadsheet's for 30 days; `documents` and `recordings` keep only what WorkBot read (the record, the frame notes), never the file or the video.

## Flow 1: a chat message

1. **Arrives.** The browser posts the conversation to `/api/chat`. The proxy has given the browser a `workbot_visitor` cookie; the public chat needs no key.
2. **Checked.** The route checks the messages (Zod and the AI SDK) and rejects unknown tools. It allows at most 20 messages in 5 minutes per browser (in memory) and 10 requests an hour per IP (`chat_requests`). A refusal is a 429 with Retry-After, before any model call.
3. **Prepared.** In parallel, it reads the prompt version for this visitor (an A/B split in `prompts`, pinned per chat in `chat_prompts`) and the chat's memory note.
   - **Memory comes from the `memories` table:** facts about this visitor, kept from earlier chats. On a chat's first message, the newest 50 are rendered into a note and saved in `chat_notes`. Every later turn sends the same note, so a chat keeps one set of instructions and its prompt cache. Earlier turns go to the model without their thinking (`streamChat`), so a note that did change, after it expired unused for 30 days, can't fail the chat.
   - So new facts reach only new chats. A caller without the cookie gets no memory.
   - If either read fails, the answer is a 503.
4. **Fitted.** A conversation over 24,000 estimated tokens keeps its first message and its newest messages. The small model summarizes the rest, once: later messages fold only what newly dropped out into the chat's summary, kept in memory per visitor and chat, and make no call when nothing did. If the summary fails, the chat goes on with the summary it had, or without one.
5. **Answered.** The chat model streams the reply with the customer tools, for up to 8 tool rounds. The prompt and tools are cached, so later steps read them at the cache price. Every call is traced under the prompt version.
6. **Remembered.** After the reply has gone out, the small model picks at most 3 new facts from the exchange into `memories`. A failure here is logged and never touches the reply.

## Flow 2: a document

1. **Uploaded.** An admin uploads up to 10 PDFs or images on /admin/inbox, which takes 2 turns of the IP's hourly budget per file, one per model call its run makes (so at most 5 files an hour). Each file becomes an `inbox` row (bytes included), and one `document/received` event per file goes to Inngest. If the send fails, the rows are deleted and the page shows the error.
2. **Read.** Inngest calls `/api/inngest` once per step:
   - `classify` picks the kind (invoice, email, letter, job posting, contract);
   - `extract` fills the kind's schema on the small model, with a confidence from 0 to 1 per field. A reply that doesn't fit the schema is sent back with the reason, 3 attempts at most.
3. **Doubtful extraction.** A field under 0.8, or one without a score, goes on the review list. When the list isn't empty:
   - The row turns `awaiting_review`, and `<team>-reviewers` get a message in the outbox naming the fields to check.
   - The run waits up to 3 days for Approve or Reject on /admin/inbox.
   - **Approve** merges the reviewer's corrections into the record and checks them against the schema; corrections that don't fit fail the run, never patched.
   - **Reject** ends the run with no request. **No answer in 3 days** expires it, again with no request. The uploader is told either way.
4. **Filed.** A certain or approved record becomes a request: `toRequest` picks the team, title and priority. Then the record is attached as a document, the row is marked stored and the uploader is notified with the link. Each of these is its own step, so a retry never files twice.
5. **Failed.** A step that keeps failing is retried 3 times; after that, `onFailure` marks the row failed with the error.
6. **The direct path, `POST /api/documents` and the new-request page,** has no review wait. It files the request at once, and the request page shows a Check badge on each field under 0.8.

## Models and what they cost

Prices are in dollars per million tokens, from `ANTHROPIC_MODELS` in `src/lib/providers.ts`.
A cache read costs the input price times its rate; a cache write costs 1.25 times the input
price.

| Model             | Input | Output | Cache read | Answers                                                                                                                                             |
| ----------------- | ----- | ------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| claude-haiku-5-5  | 0.10  | 0.50   | 1/10 input | `anthropic/small`: the chat, memory, summary, intake, voice, document classify and extract, recordings, browser agent, investigation, research plan |
| claude-sonnet-5-5 | 2     | 10     | 1/20 input | `anthropic/large`: generated dashboards; research extract and write; explainer writer and editor; a task `ROUTES` moves to it                       |
| claude-opus-5-5   | 4     | 20     | 1/20 input | Only when `--model` names it; no route uses it                                                                                                      |

Which model answers is each task's chain of routes (per D17), from the settings (per
D22): `routes` in `content/defaults.json`, under the customer's `settings` and `ROUTES`
([docs/config.md](config.md)), small first for six of the 9 tasks and large first for
generated views, research and the judge, with the other size behind for an outage. `pnpm routes` measures the
chat, extraction and triage on both sizes. On 2026-12-22 the small model scored 0.95,
0.98 and 0.94 against the large model's 0.92, 0.93 and 0.92, a tie within the judge's
error, at 0.0006, 0.0006 and 0.0002 dollars a case against 0.0085, 0.0119 and 0.0031.
[docs/routing.md](routing.md) has the measured table and the reason for each row.

What one call costs is its input tokens times the input price plus its output tokens times
the output price. Each call caps its output, so the output part has a ceiling. On Haiku:

| Call                                 | Model      | Output cap a call  | Output cost at most, on Haiku                                                                     |
| ------------------------------------ | ---------- | ------------------ | ------------------------------------------------------------------------------------------------- |
| Web chat reply, each tool round      | Chat model | 4,000 tokens       | 0.002 dollars (0.016 for 8)                                                                       |
| Memory extraction after a reply      | Small      | 500 tokens         | 0.00025 dollars                                                                                   |
| Chat summary past the context budget | Small      | 400 tokens         | 0.0002 dollars                                                                                    |
| Intake triage                        | Small      | 1,500 tokens       | 0.00075 dollars                                                                                   |
| Voice line                           | Small      | 400 tokens         | 0.0002 dollars                                                                                    |
| Document classify                    | Small      | 1,000 tokens       | 0.0005 dollars                                                                                    |
| Document extract, up to 3 attempts   | Small      | 4,000 tokens each  | 0.002 dollars (0.006 for 3)                                                                       |
| Generated view                       | Large      | 4,000 tokens       | 0.04 dollars                                                                                      |
| Browser agent step                   | Small      | 600 tokens         | 0.0003 dollars                                                                                    |
| Recording notes, 8 frames a call     | Small      | 2,000 tokens       | 0.001 dollars                                                                                     |
| Agents (investigation, explainer)    | See Agents | Their dollar limit | The explainer 0.50 dollars a run; the investigation 0.50 dollars a question, browse_site included |

Input comes on top, at 0.10 dollars per million tokens on Haiku. A whole web chat message
on Haiku, as a bound:

- **Output:** at most 8 steps of 4,000 tokens, so 32,000 × 0.50 / 1,000,000 = 0.016 dollars.
- **Input:** at most about 24,000 tokens of conversation a step, so 8 × 24,000 × 0.10 / 1,000,000 = about 0.019 dollars, plus tool results, and less once the prompt is cached.
- **Total:** about 0.035 dollars at most, plus the memory and summary calls above.

The same message costs about 20 times as much on Sonnet. `/admin/traces` shows the real spend
per call, caller and prompt version. The hourly watch alerts ops when a day's spend passes
`ALERT_DAILY_DOLLARS`, 5 dollars by default.

## Technology

| Need                              | Choice                                                                   | Reason                                                                                                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app and API in one place      | Next.js App Router, TypeScript, on Vercel                                | Pages, Server Actions and route handlers share one codebase and one deploy                                                                                                                                                         |
| Public site                       | `workbot-site`, a second Next.js app, its own Vercel project             | A public page with no database or key deploys apart from the app that holds both                                                                                                                                                   |
| UI                                | Tailwind CSS and shadcn/ui                                               | Components copied into the repo, so they can be read and changed                                                                                                                                                                   |
| Model calls in the app            | AI SDK 7 with `@ai-sdk/anthropic`                                        | Streaming, tool loops, structured output and a mock model for tests in one API                                                                                                                                                     |
| Model calls in the terminal       | `@anthropic-ai/sdk` behind a `Provider` interface                        | The same terminal runs Anthropic, a local Ollama or the Claude CLI                                                                                                                                                                 |
| Multi-agent explainer             | Claude Agent SDK                                                         | Subagents, hooks and a turn budget without writing the orchestration                                                                                                                                                               |
| An agent that pauses for a person | LangGraph.js, when the first one is built (D16)                          | Checkpoints in the Postgres the app already has; a graph drawn and tested with a scripted model                                                                                                                                    |
| Database                          | Postgres with pgvector; Neon in production, PGlite locally and in tests  | One store for rows, word search and vectors; tests run a real Postgres in memory                                                                                                                                                   |
| Durable jobs                      | Inngest                                                                  | Steps that retry alone, waits of days, cron, and a dashboard of every run                                                                                                                                                          |
| The customer's tickets            | GitHub's remote MCP server, with a sync of our own (D20)                 | One token reaches one repository; the copy in Postgres answers without waiting on GitHub. `GITHUB_TOKEN` and `GITHUB_REPO` are read only in `src/lib/config.ts`, and the ticket tools are in the terminal only, never the web chat |
| Search by meaning                 | Voyage AI voyage-3.5                                                     | Optional: without the key, search falls back to words                                                                                                                                                                              |
| Web search and pages              | Brave Search, `fetch` with SSRF checks, Chrome through `playwright-core` | Public pages only, checked after DNS and on every redirect                                                                                                                                                                         |
| Validation                        | Zod                                                                      | One schema checks a request, a model's reply and a database row                                                                                                                                                                    |
| Product analytics                 | PostHog                                                                  | Funnels from ids, with no content                                                                                                                                                                                                  |
| Tests                             | Vitest, Testing Library, Playwright against the production build         | Fast unit tests, and e2e tests on what deploys                                                                                                                                                                                     |
| The fast gate                     | turbo, a task graph over `pnpm check`                                    | Unchanged checks replay from a cache, locally and in CI: 0.2 s warm instead of 10 s sequential; no remote cache, no telemetry                                                                                                      |

## Tradeoffs

- **One model provider.** The alternative is a gateway with a second provider behind it. The price: when Anthropic is down, every model feature is down.
- **A burst limit in memory.** The alternative is a shared counter in the database or Redis. The price: each Vercel instance counts its own messages, so 3 instances allow up to 3 times 20.
- **A cookie for the public chat.** Someone not signed in is known only by a browser cookie. The alternative is requiring sign-in for the chat too. The price: their new browser starts with no memory, a cleared cookie starts a fresh 20-message burst, and the hourly IP budget is the only backstop.
- **No stored transcripts.** The alternative is saving every conversation. The price: a bad answer can't be replayed from the server, only from traces' numbers and the person's own copy; the gain is nothing to leak or erase.
- **Postgres for everything, vectors included.** The alternative is a dedicated vector store. The price: vector search scales with one Postgres, but it is one fewer service to run and to keep in sync.
- **Inngest for the document workflow and the scheduled jobs only.** The alternative is a queue and cron of our own, or no engine at all. The price: another vendor and 2 keys per environment, paid for by retries per step and waits of 3 days that survive a deploy.
- **Haiku as the default chat model.** The alternative is Sonnet. The price: weaker answers on hard questions, for about a twentieth of the cost; `ROUTES=chat=anthropic/large` changes it, and the eval measures the difference.
- **Our own agent loop, beside three frameworks.** The alternative is moving the product's agents onto LangGraph.js, the Claude Agent SDK or the OpenAI Agents SDK. The price: we keep our loop's code; per D16 the Claude Agent SDK stays on the explainer, LangGraph.js waits for the first agent that pauses for a person, and the OpenAI Agents SDK is a pattern, not a dependency. The 18 runs behind it are in [docs/frameworks.md](frameworks.md).
- **The site as a second deployable.** The alternative is a public route in the app. The price: a 56-line page with 12 files around it and a second Vercel project; folding it in would take 2 root layouts and a decision about its domain, to save those 12 files once.
- **Uploaded bytes in Postgres.** The alternative is object storage. The price: the inbox's bytes grow the database until something deletes the rows (Data, item 5); at today's volume that is nothing, and object storage would add a service and a key.
- **A request field as a typed column.** The alternative is JSONB plus configuration, so a customer could add a field. The price: a new field touches 10 files (see Score); no customer has asked for a field of its own.
- **One package with the site beside it, not a monorepo of packages.** The alternative is `apps/web`, `apps/site` and `packages/` (the request model, the rule language, the generator, the UI), each with its own `package.json`, so turbo could cache per package and the site could share code. The price today: the app's checks are one task each, so a change anywhere reruns the app's lint and typecheck (about 4 s). It would be worth it when a second app needs the app's code (a worker, a mobile backend), or when the app's typecheck alone passes 30 s; until then the split would move modules that 188 files import with `@/` (602 imports, counted 2026-12-29), for no code shared.
- **Summaries instead of full history.** The alternative is a larger context. The price: a long chat's older turns survive only as a small model's summary.

## Reliability

### As built

**Limits**

- Agent loops: 15 steps, 0.10 dollars and 60 seconds by default (`DEFAULT_LIMITS` in `src/lib/agent.ts`). The investigation gets 20 steps, 0.50 dollars and 300 seconds, its browse_site calls counted in the dollars. A limit is checked before each model call, so a run can end a little above it. The explainer gets 24 turns, 0.50 dollars and 5 minutes; the browser agent gets 15 steps.
- Chat: 8 tool rounds, 4,000 output tokens a step, and 24,000 tokens of context.
- Chat access: 20 messages in 5 minutes per browser, and 10 requests an hour per IP, shared with voice, generated views, documents and recordings.
- Inputs: an intake message is 10 to 10,000 characters, a title at most 120, an upload at most 50 MB.

**Retries**

- The AI SDK retries a failed call 2 times. The terminal's Anthropic provider retries 429s, 5xx errors and dropped connections 3 times (`MAX_RETRIES`).
- Inngest retries each workflow step 3 times.
- Extraction gets 3 attempts, each sending back why the last answer didn't fit.
- browse_site gets one more attempt in a new browser.

**Fallbacks**

- Search by meaning falls back to words without a Voyage key, or when Voyage fails.
- A failed summary leaves the chat with its kept messages and the summary it had before.
- A browser that can't finish hands back the page's text.
- An investigation stopped by a limit says so, and its findings stay.
- A failed memory update, analytics event or trace write is logged and never fails the reply.

**Guards**

- Access and validation:
  - Sign-in, roles and keys (D5, fully reversed; D24): a person or a service signs in with a key of its own and holds one role, viewer, employee, agent or admin, and every staff page, Server Action and route checks it on the server before it reads or changes anything. Who can do what, from someone not signed in to an admin, is in [docs/security.md](security.md).
  - Every route that calls a model (chat, generated views, intake, voice, documents, the new-request page's document upload, the inbox upload and recordings on a request's page) also checks the client IP's hourly budget before the model and counts only what it serves; the chat also keeps 20 messages in 5 minutes per browser. The public chat is the only one open to someone not signed in.
  - Rows: every table carries its tenant under row-level security, and the app queries as a role that sees only its own customer's rows.
  - Zod on every input and every model reply.
  - Signed Inngest calls; a deploy without the signing key refuses unsigned ones.
- Web content:
  - Public addresses only, checked after DNS and on each redirect.
  - Web text wrapped as untrusted.
  - The investigation's web tools close at its first document read, so they never carry what the documents say.
- Watching: an hourly watch alerts ops when over 10% of at least 10 calls in an hour fail, or when a day's spend passes the limit.
- Fallback chain: each task's routes, one chain per task from the settings (per D17 and D22, measured in [docs/routing.md](routing.md)), form a chain. A call that fails with a transient error (a 5xx, a 429, a 408 or a 409, never a 400) goes at once to the next model, with the same params, and a stream falls back only before it starts. Each model writes its own trace row, a failed one with its reason. When every model is down, the SDK retries the whole chain twice with backoff, and the chat then tells the browser "WorkBot cannot reach its model right now. Try again in a minute." with a Retry button. The provider's error stays in the trace and the server log. `OUTAGE` (a provider or a model id, development and test only) rehearses an outage: the named model fails with a 503 before the network.

### As missing

These do not exist yet:

- **Second provider.** The chain falls back only between Anthropic's models; `pnpm routes` prints OpenAI's rows as "no key", placeholders with no provider, routes or prices behind them. So an Anthropic outage still makes the chat, intake, voice, documents and recordings fail. The chat says it can't reach its model, and a workflow step retries and then fails.
- **Circuit breaker.** Nothing stops calling a service that keeps failing. Each request waits out its own retries.
- **Response cache.** The same question asked twice costs two model calls; only the prompt prefix is cached, by Anthropic.
- **Shared rate limit.** The burst limit is per instance (see Tradeoffs).
- **Transcripts.** No server-side record of what was said, for support, audit or replay.
- **Limits per person.** Spending is limited per IP and per browser, not per person, so an office behind one IP shares one budget (D5), and reviewers are still team addresses, not people.
- **A limit on wrong keys for the chat.** A wrong key on `/api/chat` or `/api/generate` answers 401 without counting against any budget, so the key can be guessed there without limit.

**No fallback when the service is down.** The model provider, Anthropic, is the component
with no fallback: every model call goes to it, and its chain falls back only to another
of its own models, so when the whole provider is down every model feature is down. The others, service by service:

| Component    | What happens when it is down                                                                |
| ------------ | ------------------------------------------------------------------------------------------- |
| Anthropic    | Every model call fails.                                                                     |
| The database | The chat answers 503 (it can't check the hourly budget), and pages that read rows fail.     |
| Inngest      | An upload to the inbox is refused and its rows are deleted.                                 |
| Brave Search | `web_search` returns an error the model reads; without a key the tool isn't offered at all. |
| PostHog      | Analytics events are lost; the app goes on.                                                 |
| Voyage AI    | Not this one: a failed embedding falls back to search by words.                             |

## Score

Each row is one principle WorkBot is held to, with what WorkBot does, what that costs
today, and how often the cost is paid again. "Excess" is the part of the cost the principle
does not allow, as an amount, or "nothing". Every number is counted at commit `7633381`
with the command under the table, except the customer row, counted again after the
customer moved into configuration and the investigation's lines, counted again after it
became one agent; nothing is estimated. The principles themselves, each with a check
anyone can run and the 4 questions to ask of a change, are in
[brain/architecture/principles.md](../brain/architecture/principles.md).

| Principle                                                                                             | What WorkBot does                                                                                                                                                                                                                                                                                              | Cost today (files, deploys, failure modes)                                                                                                                                                                                                                                                                                                                                                                                                                                             | Excess                                                                         | Paid again          |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------- |
| One deployable, made of modules                                                                       | 2 deployables: the Next.js app, made of modules, and `workbot-site`. The MCP servers and CLIs run on a developer's machine                                                                                                                                                                                     | A 56-line page with 12 files around it, a second Vercel project and a second CI build. Failure mode: a change at the repo root breaks the site's build (`site/src/proxy.ts` exists only to stop that)                                                                                                                                                                                                                                                                                  | Nothing: see Tradeoffs                                                         | Once                |
| Postgres, with JSONB for the flexible cases                                                           | One Postgres for every row, vectors included (D1); 8 `jsonb` columns. No document database                                                                                                                                                                                                                     | A new request field touches 10 files. Uploaded bytes stay in Postgres (see Tradeoffs)                                                                                                                                                                                                                                                                                                                                                                                                  | Nothing: what a typed column costs                                             | Per request field   |
| No RAG by default                                                                                     | The agents find, ls, cat and grep the knowledge base; embeddings are one tool among them (Data, item 2)                                                                                                                                                                                                        | 1 outside service (Voyage AI) and a `pnpm knowledge:index` rebuild after a document changes. Failure mode: a stale index ranks badly, but `cat` still reads the file                                                                                                                                                                                                                                                                                                                   | Nothing                                                                        | Per document change |
| Thin routes, plain functions, typed queries                                                           | 8 route handlers, 1,470 lines, calling `src/lib` functions; no service, repository or controller class                                                                                                                                                                                                         | Nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Nothing                                                                        | Never               |
| One agent with good tools, or a small fixed pipeline; a second agent only when an eval shows it helps | 1 design runs more than one agent with no eval of the delegation: the explainer (see Agents). The investigation is one agent, measured against the analyst and 2 specialists it replaced. Research is a fixed chain                                                                                            | The investigation: 1 agent and 1 prompt in a 468-line module (3 agents, 3 prompts and 705 lines before). A ceiling of 0.50 dollars a question, browse_site included (none before: only the analyst's 300 seconds). On the 19 golden answer cases, 0.99, 0.0010 dollars and 6.0 seconds a question, against 0.98, 0.0091 and 12.4 (see The 2 migrations). Failure mode: the web closes at the first document read, so a question that needs the web after the documents goes without it | Nothing in the investigation; the explainer's 3 subagents are not measured yet | Per question        |
| Configuration for what varies by customer                                                             | One file, `content/customers/fieldstone-supply.json`, holds the customer: its name, the assistant's name, its teams and what is filed to each, where each kind of document goes, its document owners, the sections customers may read and the research remit. `src/lib/customer.ts` parses it as WorkBot loads | A new customer edits 1 file (21 before the customer moved into configuration: 7 held its facts, 14 its prompt text). Failure mode: a mistake in the file, such as a filing rule naming no team, stops WorkBot as it loads, with a message naming it                                                                                                                                                                                                                                    | Nothing                                                                        | Per customer        |
| Boring technology                                                                                     | Next.js, Postgres, Zod, Inngest and Vercel                                                                                                                                                                                                                                                                     | 6 of the 36 runtime dependencies (4 `@langchain/*`, 2 `@openai/agents*`) serve only `pnpm frameworks` ([docs/frameworks.md](frameworks.md)), which runs one agent on 3 frameworks and delegates nothing. Failure mode: an upgrade breaks a CLI no product path uses                                                                                                                                                                                                                    | 6 dependencies, kept per D16                                                   | Per upgrade         |

### How each count was made

Each count is one command, run from the repo root in bash.

- **New customer, 1 file, 21 before.** `grep -rlE "our company|the company|company.s|a company|You are WorkBot|\"(engineering|design|product|operations|finance|support|security|legal)\"" src cli | grep -vE "\.test\.|/fixtures/|document-model|/policies\.ts|cli/explain" | wc -l` gives 0: the 1 file is `content/customers/fieldstone-supply.json`, outside src and cli. The pattern leaves out the knowledge base's section names (people, it, faq, policies), which are WorkBot's folders, not the customer's; without them it still gave 21 before the change. It leaves out tests and fixtures, and 3 generic matches: `document-model.ts` ("the company or person who sent the invoice"), `policies.ts` (it derives its owners from `knowledge.ts` and reads the policies section by name) and `cli/explain.ts` (a comment). The 7 that hold the customer's facts, all under `src/`: `lib/request-model.ts` (the 6 request teams), `lib/intake.ts` (what gets filed to each team), `lib/documents.ts` (which team a document of each kind goes to), `inngest/reminders.ts` (operations as the fallback team), `lib/knowledge.ts` (the 6 document owners), `lib/knowledge-tools.ts` (`customerSections`) and `lib/eval-generate.ts` (the teams in `TRIAGE_RULES`). The 14 whose prompts describe the company or the assistant, all under `src/lib/`: `system-prompt.ts`, `investigate.ts`, `explainer.ts`, `research.ts`, `generate.ts`, `voice.ts`, `context.ts`, `memory.ts`, `eval.ts`, `compare-retrieval.ts`, and `frameworks/researcher.ts`, `langgraph.ts`, `tools.ts` and `openai.ts`. Each now reads `content/customers/fieldstone-supply.json`. `grep -rn Fieldstone src cli` finds nothing outside tests, before and after: the cost was in the facts and the wording, not the name.
- **New request field, 10 files.** `grep -l priority src/lib/schema.ts src/lib/request-model.ts src/lib/requests.ts src/lib/intake.ts src/app/api/requests/route.ts src/app/requests/new/actions.ts src/app/requests/new/request-form.tsx 'src/app/requests/[id]/page.tsx' src/components/requests-table.tsx src/lib/request-model.test.ts | wc -l`: the column, the model, the queries, intake, the API types, the action, the form, the page, the list and a test, the path `priority` takes. Nobody added a field end to end for this count, so the 10 files stand in for the time.
- **The site, 56 lines and 12 files.** `git ls-files site | xargs wc -l`: 13 files, 347 lines, of which `site/src/app/page.tsx` is 56. CI builds it with `pnpm --filter workbot-site build` (`.github/workflows/check.yml`).
- **The investigation.** `grep -n -A4 "INVESTIGATION_LIMITS: AgentLimits" src/lib/investigate.ts` prints its 20 steps, 0.50 dollars and 300 seconds a question; browse_site's model calls count against the dollars (`spent` in `runAgent`, `src/lib/agent.ts`). `wc -l src/lib/investigate.ts` gives 468 (705 before); `grep -c "_PROMPT = " src/lib/investigate.ts` gives 1 (3 before). The score, dollars and seconds are `pnpm compare:agents`'s, on commit 3a90e56 (see The 2 migrations); the script was deleted after the run, and stays in that commit.
- **The rest.** `grep -c jsonb src/lib/schema.ts` (8); `find src/app -name route.ts | xargs wc -l` (8 files, 1,470 lines); `grep -rnE "class \w*(Service|Repository|Controller)" src` (nothing); `node -e 'console.log(Object.keys(require("./package.json").dependencies).length)'` (36); `grep -rl "@langchain\|@openai/agents" src` (only `src/lib/frameworks/`).

### The 2 migrations

The rule: only a row with an excess is a candidate, and candidates rank by how often the
cost is paid again, per question before per customer, per request field, per document
change, per upgrade and once. The 3 rows with an excess, when they were counted, rank:

1. **Test one agent against the analyst and its specialists.** 2 extra agents and 2 extra prompts on every question, no dollar ceiling, and no measurement that they help. Done: `pnpm compare:agents` (commit 3a90e56) ran the 19 golden answer cases three ways, each report scored by the eval's judge on Sonnet. The rule, fixed before the run: one agent wins if its score is not lower than the delegation's by more than the delegation's detectable change (2.8 standard errors, per D18), at lower dollars a question; between the two one-agent designs, the cheaper wins unless its score is lower by more than the other's detectable change.

   | Design (19 answer cases)                   | Judge's score | Detectable change | Dollars a question | Seconds a question |
   | ------------------------------------------ | ------------- | ----------------- | ------------------ | ------------------ |
   | Analyst (large) with 2 specialists (small) | 0.98          | ±0.02             | 0.0091             | 12.4               |
   | One agent, large model                     | 0.99          | ±0.02             | 0.0163             | 7.4                |
   | One agent, small model                     | 0.99          | ±0.01             | 0.0010             | 6.0                |

   One agent on the small model won: its score is within the delegation's detectable change, at a ninth of the dollars and half the seconds; one agent on the large model scored the same but cost more than the delegation. The investigation is now that agent, on the investigate task's route. It keeps the separation the delegation existed for: its web tools close at its first document read, so what the documents say never reaches a page they request. The 19 cases need only the documents, so the web path is checked by tests and one live question, not by the score. The explainer's 3 subagents are the next delegation to measure the same way.

2. **Take the customer out of the code.** 21 files a customer where the principle allows 1. Done: one file, `content/customers/fieldstone-supply.json`, holds what varies, and the code reads it.
3. Not picked: the 6 framework dependencies, paid per upgrade and kept per D16.

**Before and after.** Each "before" is counted at commit `7633381` and each "after" on
main, with the commands under How each count was made; the score, dollars and seconds are
`pnpm compare:agents`'s on commit 3a90e56, over the 19 golden answer cases. The decision,
and where its commits are, is D19 in
[brain/architecture/decisions.md](../brain/architecture/decisions.md).

| Measure                                  | Before | After  |
| ---------------------------------------- | ------ | ------ |
| Investigation: lines of `investigate.ts` | 705    | 468    |
| Investigation: prompts                   | 3      | 1      |
| Investigation: agents                    | 3      | 1      |
| Investigation: judge's score             | 0.98   | 0.99   |
| Investigation: dollars a question        | 0.0091 | 0.0010 |
| Investigation: seconds a question        | 12.4   | 6.0    |
| Customer: files a new customer edits     | 21     | 1      |

## Proposed backlog

1. **Second provider:** put a second provider's models, directly or through a gateway, behind each task's chain, so an Anthropic outage falls back too; their prices go in the price table so the traces stay right.
2. **Circuit breaker:** after N failures in a minute, stop calling a provider for a cool-down and answer at once with a clear message. The watch reports the breaker opening.
3. **Response cache:** cache answers to identical questions about the knowledge base, keyed by the prompt version and the documents' version, for a day.
4. **Shared rate limit:** move the per-browser burst counts from memory to Postgres or a shared cache, so every instance sees the same counts.
5. **Transcripts:** store conversations by opt-in, with a retention limit and erasure beside the memories, for support and replay.
6. **Sign-in:** done: keys, roles and 7-day sessions, every page, action and route checks a role, Approve and Reject included, and memory follows a signed-in person (D5, D24, [docs/security.md](security.md)). Left: limits per person, and reviewers as people.
7. **Count wrong keys on the chat:** charge a wrong key on `/api/chat` and `/api/generate` a turn of the hourly budget, as the other API routes do.
8. **One agent for an investigation:** the first migration under Score, measured before it was made. Done (see The 2 migrations).
9. **The customer in configuration:** the second migration under Score. Done (see The 2 migrations).
10. **The customer's ticketing system:** done: GitHub issues through GitHub's MCP server, with a sync of our own (D20); the 3 routes are compared in [docs/integrations.md](integrations.md).
