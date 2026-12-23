# Principles

WorkBot is built to 7 principles. Each one has a check anyone can run from the repo root
today, and a note on where WorkBot stands, taken from the Score in
[docs/architecture.md](../../docs/architecture.md#score). After the principles come 4
questions to ask of any change, each answered for WorkBot as it is now. When a change
breaks a principle, it says why in a decision (D1, D2, … in [Decisions](decisions.md)).

## The 7 principles

### 1. One deployable, made of modules

Ship one app, made of modules. Add a network boundary, such as a second service or a
second deploy, only where scaling or isolation forces one. No microservices.

- **Check:** `git ls-files package.json '*/package.json'` lists the deployables. Today it
  prints 2: the app and `site/package.json`.
- **Where WorkBot stands:** 2 deployables, the Next.js app and `workbot-site`, the public
  page. The site costs a 56-line page with 12 files around it, a second Vercel project
  and a second CI build, and is kept as a tradeoff in
  [docs/architecture.md](../../docs/architecture.md#tradeoffs). The MCP servers and the
  CLIs run on a developer's machine, not as services.

### 2. Postgres, with JSONB for the flexible cases

Keep every row in Postgres, and use JSONB, its binary JSON column type, where the shape
varies. No document database: Postgres keeps transactions, joins, constraints and one
query language.

- **Check:**
  `node -e 'const p=require("./package.json");console.log(Object.keys({...p.dependencies,...p.devDependencies}).filter(d=>/mongo|dynamo|firestore|firebase|couch|redis|cassandra|elastic|pinecone|weaviate|qdrant|chroma/i.test(d)).join(",")||"none")'`
  prints `none`; `grep -c jsonb src/lib/schema.ts` counts the JSONB columns.
- **Where WorkBot stands:** one Postgres for every row, vectors included (D1, D12), with
  8 `jsonb` columns in [src/lib/schema.ts](../../src/lib/schema.ts). A request field is a
  typed column, so a new one touches 10 files (question 1 below).

### 3. No retrieval-augmented generation by default

Give the agent tools to find and read. Keep the corpus in files and tables the agent can
search exactly, and treat embeddings as one tool among several. Pasting the closest
chunks into one call is the exception, not the default.

- **Check:** `grep -n 'name: "' src/lib/knowledge-tools.ts` lists the knowledge tools:
  find, ls, cat and grep, beside `search_knowledge_base`, the one that ranks by meaning,
  and `read_policy`.
  `pnpm compare:retrieval` measures the two ways on the same 10 questions; it spends
  credit, so ask first ([docs/commands.md](../../docs/commands.md)).
- **Where WorkBot stands:** the knowledge base is 52 Markdown files in Git (D11), read
  only by [src/lib/knowledge.ts](../../src/lib/knowledge.ts). The agents explore it with
  the tools in [src/lib/knowledge-tools.ts](../../src/lib/knowledge-tools.ts), and
  embeddings from Voyage AI are optional: without the key, search falls back to words.
  The price is 1 outside service and a `pnpm knowledge:index` rebuild after a document
  changes; a stale index ranks badly, but `cat` still reads the file.

### 4. Thin routes, plain functions and typed queries

A route parses its input and calls a plain function in `src/lib/`, which runs a typed
query. Never send a single table read through a controller, a service and a repository
class.

- **Check:** `grep -rnE "class \w*(Service|Repository|Controller)" src` prints nothing;
  `find src/app -name route.ts | xargs wc -l` sizes the routes.
- **Where WorkBot stands:** 8 route handlers, 1,470 lines in all, each calling `src/lib`
  functions, with Zod on every input, as
  [src/app/api/AGENTS.md](../../src/app/api/AGENTS.md) requires. No layer classes.

### 5. One agent with good tools, or a small fixed pipeline

Start with one agent and the tools it needs, or a fixed chain where code orders the
steps. Add a second agent only when an eval, a scored test of the output, shows it helps
by more than the eval can detect (D18).

- **Check:** `grep -rlE "runAgent\(" src --include="*.ts" | grep -v "\.test\."` lists the
  product's agent loops: today [src/lib/agent.ts](../../src/lib/agent.ts), the loop, and
  [src/lib/investigate.ts](../../src/lib/investigate.ts), its one caller. The Agents
  table in [docs/architecture.md](../../docs/architecture.md#agents) gives each design's
  pattern.
- **Where WorkBot stands:** the investigation is one agent on the small model, measured
  against the analyst and 2 specialists it replaced: 0.99 against 0.98 on the 19 golden
  answer cases, at 0.0010 dollars a question against 0.0091 (D19). Research is a fixed
  chain. One design still delegates with no eval of the delegation: the explainer's 3
  subagents in [src/lib/explainer.ts](../../src/lib/explainer.ts), the next to measure.

### 6. Configuration for what varies by customer

Whatever changes from one customer to the next, such as its name, its teams, what is
filed to each and who owns each document, goes in one configuration file, not in code or
prompt text.

- **Check:** the grep under "How each count was made" in
  [docs/architecture.md](../../docs/architecture.md#how-each-count-was-made) prints 0
  files in `src` and `cli` that hold the customer's facts or describe the company.
- **Where WorkBot stands:** [content/customer.json](../../content/customer.json) holds
  the customer, and [src/lib/customer.ts](../../src/lib/customer.ts) parses it as WorkBot
  loads, so a mistake, such as a filing rule naming no team, stops WorkBot with a message
  naming it. A new customer edits 1 file, against 21 before.

### 7. Boring technology

Choose tools that are widely used and well understood, and keep each runtime dependency
for a product path. A new framework needs a reason a person can read.

- **Check:**
  `node -e 'console.log(Object.keys(require("./package.json").dependencies).length)'`
  counts the runtime dependencies; `grep -rl "@langchain\|@openai/agents" src` shows where
  the framework ones are used. The Technology table in
  [docs/architecture.md](../../docs/architecture.md#technology) gives each choice its
  reason.
- **Where WorkBot stands:** Next.js, Postgres, Zod, Inngest and Vercel. 6 of the 36
  runtime dependencies (4 `@langchain/*`, 2 `@openai/agents*`) serve only
  `pnpm frameworks`, the comparison in [docs/frameworks.md](../../docs/frameworks.md),
  and are kept per D16.

## The 4 questions

Ask these of any change, in its plan or its PR. A change that makes an answer worse says
why, in the PR or in a decision.

### How many places does adding a field touch?

- **Today:** a request field touches 10 files: the column, the model, the queries,
  intake, the API types, the action, the form, the page, the list and a test. The command
  that counts them is under "How each count was made" in
  [docs/architecture.md](../../docs/architecture.md#how-each-count-was-made).
- **Why it stays:** a request field is a typed column, not JSONB plus configuration, and
  no customer has asked for a field of its own (Tradeoffs in
  [docs/architecture.md](../../docs/architecture.md#tradeoffs)). A field of the customer,
  such as a new team, touches 1 file, `content/customer.json`.

### What happens when a provider is down?

- **Today:** each task's routes in [src/lib/routing.ts](../../src/lib/routing.ts) form a
  chain, so a model that fails with a transient error hands the call to the next. Every
  route is Anthropic's, so when Anthropic is down every model feature is down (D2), and
  the chat says "WorkBot cannot reach its model right now. Try again in a minute." with a
  Retry button. Search falls back to words without Voyage AI, `web_search` returns an
  error the model reads without Brave Search, and analytics events are lost without
  PostHog. Each service's case is in the Reliability section of
  [docs/architecture.md](../../docs/architecture.md#reliability).
- **Check:** `OUTAGE=<provider or model id>` makes that model fail with a 503 before the
  network, in development and tests only.

### Can one engineer run the whole thing locally?

- **Today:** yes. `pnpm install`, then `pnpm dev` with `DATABASE_URL` unset, runs the app
  on an embedded Postgres in `.data/pg`, and `pnpm inngest` beside it runs the document
  workflow and the scheduled jobs. A model call needs `ANTHROPIC_API_KEY`, or
  `LLM_PROVIDER=claude-cli` on the engineer's own Claude subscription, which
  [src/lib/config.ts](../../src/lib/config.ts) allows only in development (D3). Voyage
  AI, Brave Search and PostHog are optional.
- **Check:** the gate (`pnpm check`, `pnpm test:unit`, `pnpm build`, `pnpm test:e2e`)
  runs on a laptop with no key, on an in-memory database; only the video tests need
  ffmpeg ([AGENTS.md](../../AGENTS.md)).

### Can an agent regenerate this part from configuration?

- **Today, yes for:** the customer, from
  [content/customer.json](../../content/customer.json); each task's model, from
  `ROUTE_TABLE` in [src/lib/routing.ts](../../src/lib/routing.ts) or `ROUTES`; the
  search index, which `pnpm knowledge:index` rebuilds from the Markdown at any time
  (D12).
- **Today, no for:** a request field, which is code in 10 files (question 1), and the
  structure of each prompt, which is code beside the agent that uses it; only the
  customer's facts and wording come from configuration.
