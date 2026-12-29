# Principles

WorkBot is built to 7 principles, each with a check anyone can run from the repo root and
where WorkBot stands today; the counts behind each standing are in the Score in
[docs/architecture.md](../../docs/architecture.md#score). A change that breaks a principle
says why in a decision (D1, D2, … in [Decisions](decisions.md)).

## The 7 principles

### 1. One deployable, made of modules

Ship one app, made of modules. Add a network boundary, such as a second service or a
second deploy, only where scaling or isolation forces one. No microservices.

- **Check:** `git ls-files package.json '*/package.json'` lists the deployables.
- **Where WorkBot stands:** 2, the Next.js app and `workbot-site`, the public page, kept
  as a tradeoff in [docs/architecture.md](../../docs/architecture.md#tradeoffs). The MCP
  servers and the CLIs run on a developer's machine, not as services.

### 2. Postgres, with JSONB for the flexible cases

Keep every row in Postgres, and use JSONB, its binary JSON column type, where the shape
varies. No document database: Postgres keeps transactions, joins, constraints and one
query language.

- **Check:**
  `grep -ciE '"[^"]*(mongo|dynamo|firestore|firebase|couch|redis|cassandra|elastic|pinecone|weaviate|qdrant|chroma)[^"]*":' package.json`
  prints 0; `grep -c jsonb src/lib/schema.ts` counts the JSONB columns.
- **Where WorkBot stands:** one Postgres for every row, vectors included (D1, D12). A
  request field is a typed column, not JSONB (question 1 below).

### 3. No retrieval-augmented generation by default

Give the agent tools to find and read. Keep the corpus in files and tables the agent can
search exactly, and treat embeddings as one tool among several. Pasting the closest
chunks into one call is the exception, not the default.

- **Check:** `grep -n 'name: "' src/lib/knowledge-tools.ts` lists the knowledge tools:
  find, ls, cat and grep, beside `search_knowledge_base`, the one that ranks by meaning,
  and `read_policy`. `pnpm compare:retrieval` measures the two ways on the same 10
  questions; it spends credit, so ask first
  ([docs/commands.md](../../docs/commands.md)).
- **Where WorkBot stands:** the knowledge base is Markdown in Git (D11), and the agents
  explore it with the tools in
  [src/lib/knowledge-tools.ts](../../src/lib/knowledge-tools.ts). Embeddings from Voyage
  AI are optional: without the key, search falls back to words.

### 4. Thin routes, plain functions and typed queries

A route parses its input and calls a plain function in `src/lib/`, which runs a typed
query. Never send a single table read through a controller, a service and a repository
class.

- **Check:** `grep -rnE "class \w*(Service|Repository|Controller)" src` prints nothing;
  `find src/app -name route.ts | xargs wc -l` sizes the routes.
- **Where WorkBot stands:** every route handler calls `src/lib` functions, with Zod on
  every input, as [src/app/api/AGENTS.md](../../src/app/api/AGENTS.md) requires. No
  layer classes.

### 5. One agent with good tools, or a small fixed pipeline

Start with one agent and the tools it needs, or a fixed chain where code orders the
steps. Add a second agent only when an eval, a scored test of the output, shows it helps
by more than the eval can detect (D18).

- **Check:** `grep -rlE "runAgent\(" src --include="*.ts" | grep -v "\.test\."` lists
  the product's agent loops: [src/lib/agent.ts](../../src/lib/agent.ts), the loop, and
  [src/lib/investigate.ts](../../src/lib/investigate.ts), its one caller. The Agents
  table in [docs/architecture.md](../../docs/architecture.md#agents) gives each design's
  pattern.
- **Where WorkBot stands:** the investigation is one agent, which scored as well as the
  analyst and 2 specialists it replaced, for less (D19). Research is a fixed chain. One
  design still delegates with no eval of the delegation: the explainer's 3 subagents in
  [src/lib/explainer.ts](../../src/lib/explainer.ts), the next to measure.

### 6. Configuration for what varies by customer

Whatever changes from one customer to the next, such as its name, its teams, what is
filed to each and who owns each document, goes in one configuration file, not in code or
prompt text.

- **Check:** the grep under "How each count was made" in
  [docs/architecture.md](../../docs/architecture.md#how-each-count-was-made) prints 0
  files in `src` and `cli` that hold the customer's facts or describe the company.
- **Where WorkBot stands:** [content/customers/fieldstone-supply.json](../../content/customers/fieldstone-supply.json) holds
  the customer, and [src/lib/customer.ts](../../src/lib/customer.ts) parses it as WorkBot
  loads, so a mistake stops WorkBot with a message naming it.

### 7. Boring technology

Choose tools that are widely used and well understood, and keep each runtime dependency
for a product path. A new framework needs a reason a person can read.

- **Check:** `grep -rl "@langchain\|@openai/agents" src` shows where the framework
  dependencies are used; the Technology table in
  [docs/architecture.md](../../docs/architecture.md#technology) gives each choice its
  reason.
- **Where WorkBot stands:** Next.js, Postgres, Zod, Inngest and Vercel. The LangGraph.js
  and OpenAI Agents SDK dependencies serve only `pnpm frameworks`, the comparison in
  [docs/frameworks.md](../../docs/frameworks.md), and are kept per D16.

## The 4 questions

Ask these of any change, in its plan or its PR. A change that makes an answer worse says
why, in the PR or in a decision.

### How many places does adding a field touch?

- **Today:** a request field touches 10 files, from the column to the form; the list and
  the command that counts them are under "How each count was made" in
  [docs/architecture.md](../../docs/architecture.md#how-each-count-was-made). A field of
  the customer, such as a new team, touches 1 file, `content/customers/fieldstone-supply.json`.
- **Why it stays:** a request field is a typed column, not JSONB plus configuration, and
  no customer has asked for a field of its own (Tradeoffs in
  [docs/architecture.md](../../docs/architecture.md#tradeoffs)).

### What happens when a provider is down?

- **Today:** each task's routes, from the settings
  ([content/defaults.json](../../content/defaults.json), D22), form a chain, so a model that fails hands the call to the next. Every route is Anthropic's, so
  when Anthropic is down every model feature is down (D2) and the chat offers a retry.
  Every other service's case is under Reliability in
  [docs/architecture.md](../../docs/architecture.md#reliability).
- **Check:** `pnpm test:unit src/lib/routing.test.ts` rehearses an outage with `OUTAGE`,
  which makes the named provider or model fail before the network, in development and
  tests only.

### Can one engineer run the whole thing locally?

- **Today:** yes. With `DATABASE_URL` unset the app runs on an embedded Postgres, and
  `pnpm inngest` runs the jobs beside `pnpm dev` ([docs/commands.md](../../docs/commands.md)).
  The one thing a model call needs is `ANTHROPIC_API_KEY`, or `LLM_PROVIDER=claude-cli` on
  the engineer's own Claude subscription, which
  [src/lib/config.ts](../../src/lib/config.ts) allows only in development (D3).
- **Check:** `pnpm check && pnpm test:unit` passes on a laptop with no key, on an
  in-memory database; only the video tests need ffmpeg.

### Can an agent regenerate this part from configuration?

- **Today, yes for:** the customer, from
  [content/customers/fieldstone-supply.json](../../content/customers/fieldstone-supply.json); each task's model, from
  `routes` in [content/defaults.json](../../content/defaults.json), the customer's
  `settings` or `ROUTES` (D22); the
  search index, which `pnpm knowledge:index` rebuilds from the Markdown at any time
  (D12).
- **Today, no for:** a request field (question 1), and the structure of each prompt,
  which is code beside the agent that uses it; only the customer's facts and wording come
  from configuration.
