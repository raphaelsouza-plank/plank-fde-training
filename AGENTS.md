# WorkBot

An enterprise workflow platform, built over Plank's AI FDE course. It is a Next.js
(App Router) app with TypeScript, Tailwind CSS and shadcn/ui.

## Commands

Use pnpm, not npm or yarn: `pnpm-lock.yaml` is the only lockfile, and `packageManager` in
`package.json` pins the pnpm version. Install with `pnpm install`.

- `pnpm dev`: start the dev server
- `pnpm build`: production build
- `pnpm lint`: ESLint
- `pnpm format`: format all files with Prettier (`format:check` only checks)
- `pnpm typecheck`: generate Next.js route types, then `tsc --noEmit`
- `pnpm test`: every test (`vitest run`): unit and e2e. Run `pnpm build` first, since e2e tests use the production build
- `pnpm test:unit`: unit tests only (Vitest), colocated as `*.test.ts` next to the code; fast, no build needed.
  They run in worker threads, and each file's in-memory database loads one empty
  database `vitest.global-setup.ts` saves before the run instead of running initdb
  (`docs/unit-test-speed.md` has where the time went)
  Components render to static HTML (`renderToStaticMarkup`); a test that clicks or types
  starts with `// @vitest-environment jsdom` and uses Testing Library, as
  `src/components/chat.test.tsx` does
- `pnpm test:e2e`: end-to-end tests in `e2e/` against the production build (run `pnpm build` first)
- `pnpm test:live`: tests that call real, paid APIs (`src/**/*.live.test.ts`, with the keys
  in `.env.local`). `pnpm test`, the gate and CI never run them. Run them only when a change
  touches a provider's request path or an acceptance criterion needs a live reply, and only
  after the key owner agrees to the cost. `LIVE_PROVIDER=claude pnpm test:live` runs it
  through the Claude CLI on your own subscription instead; `pnpm test:live -t calculator`
  runs only the tool-loop checks (Haiku, and a local Ollama model when one is running),
  `-t research` only the research chain on Haiku, and `-t "web chat"` only `POST /api/chat`
  on Haiku (`CHAT_MODEL`), `-t "generated view"` only `POST /api/generate` on Haiku, `-t memory` only
  the chat memory's extraction and round trip on Haiku, and `-t compaction` only the
  long-chat summary and a chat past the context budget on Haiku, `-t investigation` a
  policy investigation with the analyst and its knowledge base specialist both on Haiku
  and no web (the analyst 10 steps, $0.10 and 150 seconds; at most about $0.30), and `-t intake` the
  triage of a real printer message on Haiku (nothing stored), `-t scrape` the first 2
  pages of Hacker News on Haiku (more than 30 stories; about $0.002, and 30 seconds of the
  site's Crawl-delay between the pages), `-t browser` the real browser against its
  bounds (no paid API: Chrome, or Playwright's Chromium, and two servers on 127.0.0.1),
  `-t "browser agent"` the browser agent on Haiku through the legacy invoice portal fixture
  (about 5 steps with a screenshot each, $0.002), `-t "voice call"` a voice call on Haiku
  that files a printer report (at most 2 questions, then intake; about $0.001, stored in
  an in-memory database), `recordings.live -t "request recordings"` a 9-second, 3-scene recording
  attached to a request and asked about, through the Server Actions, on Haiku (needs
  Chrome and ffmpeg; 3 calls, about $0.001, stored in an in-memory database), `-t "video notes"` the video notes on Haiku over a 9-second
  recording of 3 labeled scenes that Chrome draws and ffmpeg stitches (needs Chrome and
  ffmpeg; 3 calls, about $0.002), `src/lib/extract.live.test.ts` the extraction on Haiku of
  an invoice Chrome prints to PDF, a visitor form it screenshots and the damaged-delivery
  email (needs Chrome; 3 calls, about $0.002, at most 9 with corrections, about $0.02),
  `-t "chat eval"` three golden cases of the chat eval, one of each kind, answered by
  the chat model and graded by Haiku, each at 0.7 or more (6 calls, about $0.006, at most
  about $0.05), and `-t explainer` the
  whole explainer pipeline on Haiku, on your Claude Code sign-in (subscription usage,
  not ANTHROPIC_API_KEY).
  Their output is printed
- `pnpm explain "<question>"`: the explainer in the terminal (`cli/explain.ts`): the
  researcher, writer and editor answer from the policies, each tool call and handoff
  prints dimmed as it happens, then the verdict, the reply, the turns and the cost. It
  runs on this machine's Claude Code sign-in, not ANTHROPIC_API_KEY, so it spends your
  subscription's usage; local use only, like the `claude` provider. Without a sign-in it
  says to run `claude` and use /login, or to set CLAUDE_CODE_OAUTH_TOKEN
- `pnpm knowledge:index`: rebuilds the knowledge search index (`cli/knowledge-index.ts`)
  in the app's database and reports the documents and their chunk count. Only changed
  documents are rewritten. With `VOYAGE_API_KEY` set, chunks also get voyage-3.5
  embeddings, which spends Voyage AI credit; without it, search matches words only. The
  database needs pgvector: PGlite and Neon have it, a local Postgres needs
  `brew install pgvector`
- `pnpm compare:retrieval`: asks the 10 questions in `src/lib/compare-retrieval.ts` two
  ways on claude-haiku-5-5 (`cli/compare-retrieval.ts`): from the 5 best chunks pasted into
  one call, and by the investigation, its analyst and knowledge base specialist both on
  Haiku, exploring with the knowledge tools (no web; the analyst and each specialist call $0.10 at most per question). Each pair prints with both answers' tokens and grades, its first line ending with
  both answers' dollars (`costOf`; the agent's is the investigation's total) (an
  answer is correct when it states the figure or rule each question expects and cites a
  document that holds it; a failed call, or an investigation a limit stopped, counts as FAILED and the
  run goes on), then the list: the questions one approach got wrong, the
  token ratio, a hybrid judged from both runs, and whether the expected trade holds.
  `--save` writes the list to `docs/retrieval-comparison.md` (run `pnpm format` after). It spends
  ANTHROPIC_API_KEY credit (about $0.06 a run): ask before running it
- `pnpm scrape <url> [--pages n]`: prints the suppliers a web page states as JSON
  (`cli/scrape.ts`), with `scrape` and `SupplierSchema` from `src/lib/scrape.ts`: name,
  hours, services, prices and contact, each copied as the page writes it, null for what
  the page doesn't state. `--pages n` (1 by default, 20 at most) follows each page's next
  link. One claude-haiku-5-5 call per page with ANTHROPIC_API_KEY, which spends that key's
  credit: ask before running it. Before scraping a site you don't own, read its terms of
  use (what it allows) and its robots.txt (what it asks crawlers to skip). Content a page
  draws with JavaScript isn't in its HTML, so the scraper doesn't see it: a JavaScript
  page gives few or no records. Firecrawl, a paid service that fetches, renders and cleans
  pages for a model, would close that gap; it isn't used here
- `pnpm browse --start <url> "<task>" [--steps n]`: a browser agent in the terminal
  (`cli/browse.ts`): `browse` from `src/lib/browse.ts` drives `chromeBrowser(start)` one
  action at a time and prints each action with its reason, then the answer, the reason it
  gave up, or "Stopped after N steps" (15 steps by default, 50 at most). Each step is one
  claude-haiku-5-5 call with a screenshot on ANTHROPIC_API_KEY: ask before running it. Try
  it on `file://$PWD/src/lib/fixtures/legacy-portal.html`. Run it only on sites you may
  automate, in a sandbox, never against production systems
- `pnpm video <file> [--every n] [--ask "<question>"]`: notes on a recording in the
  terminal (`cli/video.ts`): a frame every n seconds (2 by default, 90 at most) described
  by claude-haiku-5-5, 8 frames a call, then the frame count, a timeline with time spans
  and, with --ask, an answer from the notes with its time. It spends ANTHROPIC_API_KEY
  credit (90 frames are 12 image calls, plus 1 for the timeline and 1 for the answer): ask
  before running it. Only the pictures are read; the audio isn't transcribed, which would
  need a hosted speech-to-text provider. Needs ffmpeg and ffprobe (`brew install ffmpeg`)
- `pnpm extract <file or url> [--as invoice|email|letter|job]`: a document's record in the
  terminal (`cli/extract.ts`): a PDF or an image read whole, HTML as its text, anything
  else as text, or a public web page; claude-haiku-5-5 fills in the kind's schema
  (`src/lib/document-model.ts`), classifying the document first without --as (one more
  call). Prints the kind and how it was chosen, the record as JSON, the confidence in
  each field and the fields to check (under 0.8). It spends ANTHROPIC_API_KEY credit, a
  PDF or an image by the token: ask before running it. Try it on
  `content/eval/documents/email-1.txt`, the damaged-delivery email
- `pnpm extract:eval`: the extraction eval (`cli/extract-eval.ts`): the 19 documents in
  `content/eval/documents` (6 invoices, 5 emails, 5 job postings, 3 letters and forms),
  each drawn by Chrome (an invoice printed to PDF, anything else a PNG screenshot),
  classified and then extracted on claude-haiku-5-5 with its expected kind's schema
  (`expected.json` holds each document's kind and 5 fields to check). Prints a Markdown
  row per document, with each wrong field as expected → extracted, then the kinds right
  and the fields right with the percentage, and exits 1 under 90%. 38 calls, one after
  another, about $0.01, on ANTHROPIC_API_KEY: ask before running it. CI doesn't run it.
  A wrong field is a question, not a verdict: the expected value may be the one to fix.
  Add every corrected document, with its expected fields, so the number shows when a
  prompt or model change made extraction worse
- `pnpm eval [--prompt name@version] [--runs n] [--only answer|escalation|refusal]`: the
  chat eval (`cli/eval.ts`): each case of `content/eval/golden.json` answered by the chat
  model (CHAT_MODEL) with the prompt version (`workbot/system@1` by default, read from the
  app's database, `DATABASE_URL` or `.data/pg`) and graded by the small model, a row per
  case (mean, spread, forbidden phrases found, last reason), then the overall mean; it
  exits 1 when a case failed. Every call is traced under the tenant `eval`. Run it before
  giving a prompt version traffic and compare its mean with the live version's. It spends
  ANTHROPIC_API_KEY credit (about $0.03 a run of the 12 cases on Haiku, at most about
  $0.20): ask before running it
- `pnpm inngest`: Inngest's dev server (`inngest-cli`, its binary fetched by its install
  script, allowed under `allowBuilds` in `pnpm-workspace.yaml`), pointed at
  `http://localhost:3000/api/inngest`: run it beside `pnpm dev`, and its dashboard at
  localhost:8288 lists the functions (`/functions`) and their runs
- `pnpm icons`: regenerate `src/app/favicon.ico` from `src/app/icon.svg` after changing the SVG
- `pnpm check`: the fast gate: lint, format check and typecheck.
- `pnpm sync:commands`: rewrites `.opencode/commands/` from the skills in `.claude/skills/`
  (`scripts/sync-commands.mjs`): one command per skill, its description as the only front
  matter OpenCode documents, then the skill's body. Run it whenever a skill changes
- `pnpm test scripts`: `scripts/agent-config.test.ts` alone, which keeps the three agent
  CLIs' configurations in step (see "Where each CLI reads its policy") and checks the
  GitHub issue form and pull request template (`docs/agentic-development.md`); `pnpm test`
  runs it with the rest
- `pnpm try:anthropic "<prompt>"`: stream a real reply from the default model of
  `anthropic()` in `src/lib/providers.ts`, with WorkBot's system prompt from
  `src/lib/system-prompt.ts` (needs `ANTHROPIC_API_KEY` in `.env.local`). Put
  `--provider claude` first to go through the Claude CLI on your own subscription
- `pnpm chat [--provider anthropic|ollama|claude] [--model <id>] [--effort <level>] [--temperature <n>] [--max-tokens <n>]`:
  WorkBot in the terminal (`cli/chat.ts`), a conversation with the system prompt that
  can switch models mid-way. `/help` lists its commands (`/model`, `/system`, `/cost`,
  `/exit`), and `/research <question>` runs the research chain in `src/lib/research.ts`
  (plan on the small model, extract and write on the large one, with numbered citations);
  its calls count in `/cost`. `/investigate <question>` runs `investigate()` in
  `src/lib/investigate.ts`: the analyst on the current Anthropic model and the specialists
  on the provider's small one (other providers are refused), printing each log entry on one
  line as it happens (`formatEntry`): the clock (HH:MM:SS) and the agent, then `·` and
  the text for a thought, `⚙` and the call for a tool (input and result cut to 160
  characters, so the report isn't printed twice) or `✓` with the outcome, steps and
  dollars when a run ends; then the report and a last line with the cost by agent and
  in all; every agent's model calls count in `/cost` too. Anthropic needs `ANTHROPIC_API_KEY` in `.env.local`; `ollama` needs a local
  Ollama server with a pulled model (`ollama pull <model>`); `claude` runs `claude -p` on
  your own Claude subscription (models `haiku`, `sonnet`, `opus`), for local use only.
  The model gets `employeeTools` from `src/lib/tools.ts` (the Claude CLI gets none): the
  knowledge tools over all 5 sections, the calculator, `read_url`, `save_note` and, with a
  Brave key, `web_search`; each call shows dimmed, as it happens. Notes go to the app's database (`DATABASE_URL`, or
  `.data/pg`), owned by your username; with the embedded `.data/pg`, don't run `pnpm chat`
  while `pnpm dev` has it open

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
  5 sections (`policies`, `manuals`, `it`, `faq`, `people`), each with front matter
  (`title`, `owner`, `updated`, and `summary` for policies) and `##` headings that stand
  on their own, since search returns headings. Only `src/lib/knowledge.ts` reads them;
  `src/lib/policies.ts` is a view of the policies section, which `/policies` shows. The
  folder's `AGENTS.md` has the rules
- `src/lib/knowledge.ts` also searches them: `listDocuments`, `getDocument(path)`
  (`<section>/<slug>`), `chunksOf(document)` (the opening paragraph and one chunk per
  `##` heading), `indexKnowledge(embedder?)`, `find(query, embedder, sections?)` and
  `grep(pattern, path?)` over the raw text. `indexKnowledge` writes the `chunks` table
  (created on first use with `CREATE EXTENSION vector`, not with the app's schema, so the
  rest of the app runs without pgvector): a tsvector for words and, given an embedder, a
  `vector(1024)` embedding, voyage-3.5's size; a model of another size needs a column of
  that size. It is idempotent per document path: a changed document's chunks are
  replaced, the rest left alone. The first `find` on an empty table builds the index.
  `find` searches by meaning (cosine) when the chunks carry embeddings and an embedder is
  given, and otherwise by words (a tsquery matching any of the question's words, ranked
  by how many match); both only in the allowed sections, and the result names its mode
- `src/lib/embeddings.ts`: `getEmbedder()`, Voyage AI's voyage-3.5 over `fetch`, only
  when `VOYAGE_API_KEY` is set (null otherwise)
- `public/`: static files served as-is
- `cli/`: terminal programs run with plain Node (`cli/chat.ts`); their logic lives in
  `src/lib/` (`session.ts`, `chat-commands.ts`) so it is unit tested. They run with
  `--conditions=react-server`, under which `server-only` is an empty module, so they can
  load `config`, the database and the tools; client components still can't. Every module
  on that path imports the others with relative `./x.ts` paths, not `@/`, which plain
  Node can't resolve
- `src/lib/chat.ts`: the web chat (`POST /api/chat`) through the AI SDK: `chatModel()`
  picks the configured provider's model from the same lists as `pnpm chat` (or
  `CHAT_MODEL`), and `chatTools()` wraps `customerTools` from the same registry: the
  knowledge tools scoped to `customerSections` (faq and policies), the calculator and
  `read_url`, with no notes (the web has no signed-in users) and no web search. `src/lib/chat-access.ts` guards the route: callers send
  `Authorization: Bearer <CHAT_API_SECRET>` (without a secret, it is open only on a local
  dev server), and each client IP gets 10 requests an hour, counted in `chat_requests`.
  Before that, each browser gets 20 messages in 5 minutes (`peekChatBurst` and `countChatBurst`, with
  `CHAT_BURST`, through `check` and `record` from `src/lib/rate-limit.ts`, a sliding
  window in memory, so each instance counts only its own calls, kept to the 10,000 keys
  used last). The route checks the burst, then takes the hourly budget, and counts the
  burst only once both allow the message, so a refused one isn't counted; each refusal
  is a 429 with Retry-After. `/api/requests` (GET and POST) needs the same key, and each
  wrong key counts against that hourly budget (the intake form files through its Server
  Action, and the e2e server runs with a throwaway key)
- `src/lib/agent.ts`: `runAgent`, an agent loop over the AI SDK: one model call per step
  (15 steps, $0.10 and one minute at most by default), each tool call run by the loop
  and its result appended as one tool message per step. A throwing tool or an invalid
  call (unknown tool, rejected input) comes back to the model as an error result, never
  an exception. It ends on a text answer or the `done` tool (both `stopped: "answered"`),
  or on a limit: cost from `priceOf` (`src/lib/providers.ts`) times each call's usage, and
  one deadline set at the start that every model call and tool gets, so none outlives it
  (a run stopped by a limit still hands back its messages; a reply cut off or empty is
  sent back to be answered again), caches the system prompt and history,
  and emits `thought` and `tool` events as it runs. Tested with a scripted
  `MockLanguageModelV4`
- `src/lib/investigate.ts`: `investigate(question, { analyst, specialist }, { on, limits,
browser, web })`, an investigation by three agents, each a `runAgent` loop with its own
  prompt, so a test scripts every one. The **analyst** (`analyst`, the large model:
  `chatModel()`) decides and writes: it asks the knowledge base first, the web only for
  what the documents don't cover or when the question names a site, and ends with
  `write_report`; 15 steps, $0.50 and 300 seconds (`ANALYST_LIMITS`). Its other tools
  are the two specialists, both on `specialist`, the small model (`chatModel("small")`):
  `ask_knowledge_base` (find, ls, cat, grep over every section; sources are document
  paths such as `policies/refunds`) and, unless `web: false`, `ask_web` (`read_url`,
  `browse_site`, and `web_search` with `BRAVE_SEARCH_API_KEY`; sources are URLs).
  `browse_site({ url, task })` runs `browse` on the small model in `chromeBrowser(url)`
  (`publicBrowser()`: only a public http(s) address, checked with `checkUrl` before
  Chrome opens, since the model, or a page it read, picks it), or in the `browser`
  option's, 8 steps at most, and closes it in a `finally` (a close that fails doesn't
  change the outcome). A thrown error (a crash, no browser) gets one more attempt in a
  new browser, unless the specialist's time is up, and an error on that one becomes a
  "failed" outcome, never a throw. On done it returns the answer; on any other outcome,
  "The browser could not finish (<outcome>: <text>). The page's text instead:" and the
  page's text through `readPage`, as `read_url` reads it (public addresses only, at most
  6,000 characters, `FALLBACK_CHARACTERS`); past the specialist's deadline it returns the
  outcome alone. With a search key, the web specialist's prompt
  says to search for another page when one couldn't be read. Each browser model call is
  added to the web specialist's cost as it returns (`on.spend`), so an attempt that fails
  midway is on the bill. `specialist(agent, name, description, system, tools)`
  makes each one a tool: its run is `runAgent` with its tools plus the shared
  `save_finding`, which appends to the run's one list of findings, and its task is the
  analyst's question plus "Known so far" with the latest 20 findings (the web specialist
  gets only the web's, so a page's injected text can't have it send out what the
  documents say); it returns its answer as text. A web specialist's run may call
  `browse_site` once, and its deadline stops the browser agent between steps. Each specialist has 8 steps, $0.20 and 90 seconds (`SPECIALIST_LIMITS`),
  never past 30 seconds before the analyst's deadline (`REPORT_TIME_MS`), since it runs
  inside the analyst's tool call: one a limit stops returns a sentence that says so (its
  findings stay); one the analyst's deadline cuts short fails as a tool, and the analyst
  goes on with the error. It returns the report (ending with the findings and their
  sources; a run a limit stops first returns "The investigation stopped (<reason>) before
  a report was written" and the findings so far), the findings, the log and the cost by
  agent and the total. The log is `Entry[]`: `{ at, agent }` plus a thought (`text`: the
  model's words between tool calls, a specialist's final answer too), a tool (`name`,
  `input`, `result`, `failed`) or a done (`outcome`, `steps`, `dollars`, for each run).
  `events(run, agent)` adapts the loop's callbacks to entries and `record` appends one
  and calls `on.log`. It is in the order things happened: the loop records a tool call
  once its result is in, so a specialist's entries come before the analyst's call that
  ran it. Dollars come from `costOf(modelId, usage)` in `src/lib/providers.ts` (the price
  table; a model with no published price costs 0, as in `/cost`, while `runAgent` still
  charges it the most expensive price for its dollar limit), the browser agent's calls
  included. It and `agent.ts` import with relative paths, so
  `pnpm chat` can load them
- `src/lib/tool.ts`: the `Tool` type, `tool()` and `inputSchema()`, which every registry
  tool is built with (`src/lib/tools.ts` re-exports them). `run` parses its input with
  the tool's schema, so defaults and trimming apply to every caller, tests included
- `src/lib/web.ts`: `fetchPage(url)` fetches a public page and returns its HTML and the
  address it was finally read from: only http(s), never a private or local address
  (checked after DNS, on every redirect, and again on connect), HTML or plain text only,
  at most `MAX_PAGE_BYTES`; an error answer throws `ReadPageError` with its `status`.
  `readPage` (`read_url`) is `fetchPage` plus `htmlToText`; `searchWeb` is `web_search`
- `src/lib/scrape.ts`: `scrape(url, Item, model, { pages, limit })` turns pages into
  records of the Zod schema `Item`: each page's text (cut to `limit`, 12,000 characters
  by default) goes to the model under its address, on the first line, with the
  instruction to copy values exactly as written; the records come back validated, then
  `nextLink(html, base)` finds the next page (a rel="next" link, or a link whose text is
  next, more, older, › or »), up to `pages` pages (1 by default). A page with no records
  adds none; a page that can't be fetched throws fetchPage's error. To keep cost down the
  model gets only `recordsSection(html)`: the page's `<main>` (or role="main"), otherwise
  its body without header, nav, aside and footer; the next link still comes from the whole
  page. Each schema's records are cached in memory by page address, so a page read again in the same process (a `pnpm scrape` run) costs no fetch and no model call; at most 500 pages, oldest out. It reads politely: every request
  sends `User-Agent: WorkBot-Scraper/1.0` (nothing personal), each site's robots.txt is
  read once (`src/lib/robots.ts`: its group for WorkBot-Scraper, else `*`; the longest
  rule wins; a 404 or 410 allows all; any other failure allows nothing and isn't kept; patterns are matched without regular expressions, so a hostile file can't stall it) and a disallowed page, or a redirect to one, throws before it reaches the model, and pages are at least 1 second apart, or the site's
  Crawl-delay, up to a minute
- `src/lib/browser-agent.ts`: a `Browser` for an agent that works from screenshots: 9
  methods (`goto`, `screenshot`, `click(x, y)`, `type`, `press`, `scroll(dx, dy)`, `wait`
  (10 seconds at most), `url`, `close`). `chromeBrowser(start)` runs it with
  `playwright-core` on the Chrome installed on the machine, or Playwright's Chromium when
  Chrome is missing (`pnpm exec playwright-core install chromium`): headless, 1024 by 768,
  service workers blocked, every dialog dismissed as it appears, a popup becoming the page
  on screen. Pages are untrusted, so every request is held to `bounds(start)`: the start
  site (same scheme, host and port), or an http(s) address whose host resolves only to
  public addresses (`checkUrl` in `src/lib/web.ts`, the rule `fetchPage` uses); a
  `file://` start allows that one file and no other. The check
  is a route on the browser context, not the page, so it covers a goto, a click, an
  embedded image, a popup and WebSockets; routes don't see redirect hops, so each request
  is fetched without following redirects and the target is checked before the browser
  follows it. A blocked goto throws a `BrowserError` that says why. Chrome starts inside
  its sandbox, with WebRTC over UDP and DNS prefetch and preconnects turned off, since the
  routes can't see them. Known gaps: the bounds check and the connection resolve DNS
  separately, so a host that changes its answer in between (DNS rebinding) isn't stopped,
  unlike `fetchPage`; and the start site is allowed without a DNS check, by design, so a
  portal on the private network works
- `src/lib/browse.ts`: `browse(goal, start, model, browser, { maxSteps, on: { step, spend }, signal })` (`on.spend` gets each model call's tokens as it returns, the result's `tokens` their total; `signal` stops it between steps), the loop
  of Anthropic's and OpenAI's computer-use tools on one browser: each step sends the task,
  the address, the history (every action with its why and what came of it) and a
  1024×768 screenshot, gets one `Action` back through `Output.object` (a discriminated
  union: click {x, y}, type, press Enter/Escape/Tab, scroll {dy}, wait {seconds}, goto,
  done {result}, give_up {reason}, each with a `why`), runs it and records it. A failed goto is written into the history as "page did not load", never thrown, and so is a goto off the start site whose address carries a query or fragment (refused, since a page's injected text could use one to smuggle out the task or what the agent read). A model answer that isn't a valid action ends the run as stopped, with its steps so far. The prompt
  states the viewport, since coordinates are read off the screenshot. Cost: one model call
  with an image per step, so runs are budgeted in steps
- `src/lib/video.ts`: notes on a recording. `extractFrames(file, { every, limit })` runs
  ffmpeg with `fps=1/every` (a frame at 0 s, then every `every` s), a scale to at most
  1024 pixels wide (never up), `-frames:v limit` (90 by default) and `-t every × limit`
  before the input, so a long recording isn't decoded past its last frame, writing PNGs to its
  output, cut apart by `splitPngs` at each PNG signature and read to the IEND chunk;
  frames are `{ at, png }`. `duration(file)` asks ffprobe for the length (null when the
  file doesn't state it, as many browser-made WebM recordings don't); both throw a
  `VideoError` (ffmpeg missing, a file it can't read). `describeFrames(frames, model, {
batch })` sends 8 frames a call (`DESCRIBE_BATCH`), 3 calls at a time
  (`DESCRIBE_CONCURRENCY`), each frame after a text part with its time, and returns a
  note `{ at, text }` per frame, in frame order, through `Output.object`, text on screen
  copied in quotes. Notes are matched to frames by time, and by position only when the
  reply has one per frame; a frame with no note gets "(no note)", never another's. `summarize(scenes, model)` writes the timeline, one span `{
from, to, text }` per stretch of time, merging consecutive frames that show the same
  thing (`formatSpan`: `0:00–0:04  …`); `askRecording(scenes, question, model)` answers
  from the notes in 1 text call, not another pass over the images, with the time.
  `src/lib/fixtures/scene-video.ts` makes a recording of labeled scenes for the live
  test: Chrome draws each label, ffmpeg only stitches (some builds have no drawtext),
  3 seconds a scene. The unit tests run ffmpeg on recordings they generate
- `src/lib/recordings.ts`: recordings attached to a request, in the `recordings` table
  (request, name, seconds, null when the file doesn't state it, `scenes` and `summary`
  as jsonb, time): `saveRecording`, `listRecordings(requestId)` (oldest first, without the frame
  notes, which only a question needs) and `getRecording(id)`. Only WorkBot's notes and timeline are kept, never the video. The
  scenes and timeline are bound as the arrays themselves: postgres.js and PGlite both
  serialize a value bound to a jsonb column, so a JSON string would be encoded twice.
  On a request's page (`src/app/requests/[id]/`), "Attach a recording" (`RecordingUpload`:
  a hidden file input whose change event calls `requestSubmit()`, and a `PendingButton`
  from `src/components/pending-button.tsx`, which shows a spinner and "Reading the
  recording…" while the action runs) calls `attachRecording(id, state, formData)`. It
  streams the file to a temporary directory, extracts the frames, reads the length, has
  the small model describe them and write the timeline, saves the row, records
  `recording_attached` (request id and seconds) and calls `refresh()`; a finally block
  removes the directory. Under each recording's timeline, `RecordingQuestion` calls
  `askAboutRecording(recordingId, state, formData)`, which answers from the stored notes
  in 1 call and returns `{ question, answer }` for useActionState. Both count against
  the caller's hourly budget, shared with the chat (`chatRequestsLeft(ip)` says how much
  is left): a question 1 turn, an attach 1 per 8 frames (one model call each), the first
  taken before the file is written or ffmpeg runs, the rest once the frames are counted,
  and a recording that needs more turns than are left is refused. A database or model
  failure shows a message, never an error page. An attach reads at most 80 frames, 10
  batches, the most one hour's turns pay for, so up to 2:40; past that the page says
  WorkBot read only the first 2:40. Uploads go
  up to 50 MB (`experimental.serverActions.bodySizeLimit` in `next.config.ts`), and the
  page's `maxDuration` is 300 seconds (a 2-minute recording is 60 frames and 8 calls).
  Without ffmpeg (Vercel has none, and caps bodies at 4.5 MB) the upload says recordings
  can't be read on this server
- `src/lib/document-model.ts`: what WorkBot reads out of a document, one Zod schema per
  kind in `documentSchemas`, keyed by `DOCUMENT_KINDS` (`invoice`, `email`, `letter` for
  letters and filled forms, `job_posting`), for `Output.object({ schema })`. Every field
  is described for the model, and the enum descriptions (`EMAIL_INTENTS`, the email's
  urgency, which reuses `PRIORITIES`, and `WORKPLACES`) are the only place their rules
  live: an email about something that went wrong is a complaint even when it asks for a
  fix or a replacement. Every field is required, nullable rather than optional, so the
  same schema works with OpenAI's `strict: true` and with @ai-sdk/anthropic's default
  `structuredOutputMode: "auto"`. Dates are strings the model writes as YYYY-MM-DD, with
  no schema constraint, since only the model can read "October 1, 2026". Nothing reads
  documents with it yet
- `src/lib/extract.ts`: a document into a record. A `Source` is `{ kind: "text", text }`,
  `{ kind: "url", url }` or `{ kind: "file", data, mediaType }` (`MEDIA_TYPES`: PDF, PNG,
  JPEG, WebP). `content(source)` makes the message parts: text cut at 20,000 characters
  (`MAX_TEXT_CHARACTERS`), a page read with `fetchPage` (public addresses only, redirects
  checked, at most 512 KB, `EXTRACT_PAGE_BYTES`) and `htmlToText` under its address, a
  file as a file part, whole, billed by the token (a PDF past the model's page limit
  fails; it isn't split). A file over `MAX_FILE_BYTES` (5 MB for an image, 32 MB for a
  PDF, Anthropic's limits) throws `ExtractError`, and `fromPath` checks the size before
  reading.
  `fromPath(path)` reads .pdf, .png, .jpg, .jpeg and .webp as files, .html as its text,
  anything else as text. `extract(input, schema, model, { attempts, threshold })` (a
  source, or parts already made, so a page is read once) wraps the schema as `{ data,
confidence: [{ field, score }] }`, an array, since a record with open keys needs
  `additionalProperties`, which OpenAI's strict mode forbids. On `NoObjectGeneratedError`
  it appends the raw answer as an assistant message (left out when the answer is empty,
  which Anthropic rejects) and "That did not match the schema:
  <reason>. Return the corrected record only." (`missReason`: Zod's issues, or the
  parser's message), then tries again; a reply with no text and no stop (a refusal, a
  cut-off) is a miss too, named by its finish reason. 3 attempts by default, then it
  throws `ExtractError`
  after the last. It returns `data`, `confidence` keyed by field (kept within 0 to 1),
  `review` (fields under the threshold, 0.8 by default, or without a score) and
  `attempts`. `classify(input, model)` picks the kind in one call (an answer that isn't
  a kind throws `ExtractError`, asking for --as): the simplest progressive extraction,
  the kind first, then the kind's schema
- `src/lib/extract-eval.ts`: the eval's logic, so it is unit tested: `loadExpected`,
  `same(expected, actual)` (numbers within half a cent; a string whose words contain the
  expected words, so a name inside a longer line counts but a shortened title doesn't;
  every expected list item among the extracted ones; every expected key of an object;
  null as null, "" or []), `evaluate` (classify, then extract with the expected kind's
  schema from the same parts; a step that throws `ExtractError` is recorded in the row,
  its fields scored wrong, and the run goes on), `row`, `summary` (`EVAL_THRESHOLD`, 0.9), `renderAs` and
  `pageOf` (a text document as an escaped monospace page)
- `src/lib/documents.ts`: documents as requests. `toRequest({ type, data })` (a union by
  kind, so each branch sees its own record) makes the request: an invoice goes to
  finance, titled "Pay <vendor> invoice <number>, <currency> <total>"; an email that is a
  complaint or a question goes to support, any other email to operations, with its
  urgency as the priority; a letter, a form or a job posting goes to operations; the
  title is cut to 120 characters and the details to 2,000. `ingest(source, name, model)`
  reads the source once, classifies it, extracts it, files the request and keeps the
  record with `saveDocument` in the `documents` table (request, type, name, time, and
  data, confidence and review as jsonb, bound as the values themselves); `listDocuments`
  reads them back, leaving out a row that doesn't parse. Two model calls (`INGEST_CALLS`), so each filing costs 2 of the IP's
  hourly turns. `POST /api/documents` takes JSON `{ text }` or `{ url }` (public http(s),
  checked with `checkUrl`), or a multipart file under `document` (one check tells them
  apart), behind the chat key, and answers 201 with `{ request, document }`. On the
  new-request page, "File it from a document" (a `FileUpload` from
  `src/components/file-upload.tsx`, which "Attach a recording" uses too, wrapped in
  `DocumentUpload`) calls `submitDocument`. It needs the chat's access key, which the page
  sends from the tab's sessionStorage (`src/lib/access-key.ts`) and asks for when it is
  missing or wrong (a wrong key costs a turn); then it checks the file's type and size
  before reading it, ingests it and redirects to the request. A failure to record
  analytics never fails a filed request; the request's page shows the record under Documents with
  `DocumentFields`, a Check badge on each field to review. The page and the route allow
  120 seconds
- `src/inngest/`: durable workflows on Inngest. `client.ts` is the client (`id:
"workbot"`), with `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` from `config`: with no
  signing key it is in dev mode, against `pnpm inngest`'s dev server, but only where
  `config.inngestDevAllowed` (a local dev server or the tests; INNGEST_DEV is never read),
  since dev mode skips request signatures: a deployment without the key stays in cloud
  mode, and the SDK refuses every unsigned call to `/api/inngest`; with the keys
  (Inngest's Vercel integration sets them and syncs the functions on each deploy) it talks
  to Inngest Cloud. `events.ts` holds the events, each an `eventType` with a Zod schema,
  each naming a document by `id`, its inbox row: `document/received`, `document/reviewed`
  (the decision, approved or rejected, and the corrected fields) and
  `reminders/requested`. `document-approval.ts` is the workflow (`retries: 3`, per step):
  the steps `classify` and `extract` (on the small model, the bytes read from the inbox
  row), then, when fields need review, `waitForEvent("review", { event: documentReviewed,
match: "data.id", timeout: "3d" })` started together with `ask-for-review` (the row
  awaits review, and `<team>-reviewers` are told which fields to check), so a review
  sent at once is never missed: no answer runs `expire`, a rejection `reject`, and an
  approval's corrected fields are merged into the record and checked against the kind's
  schema (`corrected`: unknown keys dropped; a value that doesn't fit fails the run with
  a `NonRetriableError`, as a missing inbox row does);
  then `file` (the request `toRequest` makes; it returns the id, title and team, since a
  step's result is serialized), `attach` (the record as a document on the request), `store`
  (the row, now stored: a separate step, so a retry never saves the record twice) and `notify` (the uploader, with the link). Every step writes its
  outcome to the row. `onFailure`, served as its own function, marks the row failed with
  the error once a step's retries are spent. `reminders.ts` runs every morning at 9 (UTC,
  `cron("0 9 * * *")`) and on `reminders/requested` (which names nothing): `find-waiting`
  (rows awaiting review for 24 hours or more, `waitingSince(24)`) and a `remind-<id>`
  step nudging each one's reviewers, then `find-stale` (requests open 7 days or more,
  `openRequestsOlderThan(7)`) and a `check-in-<id>` step to each one's team (a mail
  integration would map a team to its addresses); one step per message, so a retry never
  sends one twice. An item with a message about it in the last 20 hours is skipped, so
  the daily run and a manual one don't nudge it twice, and a record that can't make a
  request still gets its reminder, sent to operations-reviewers. Notifications link to
  the document's row, `/admin/inbox#<id>`. `functions.ts` lists what `/api/inngest` serves: document-approval,
  its failure handler, reminders and watch. `watch.ts` runs every hour
  (`cron("0 * * * *")`) and on `watch/requested`: its `check` step reads the traces of
  the last hour and the last day (`traceTotals`, one query each) and keeps the alerts `alertsFor`
  finds, a failure rate over 10% across at least 10 calls in the hour, and a day's
  spend over `config.alertDailyDollars` (ALERT_DAILY_DOLLARS, 5 by default; anything but
  a positive number throws), dropping one already sent within its window (an hour for
  failures, a day for spend, by its link through `notifiedSince`); an `alert-<n>` step
  writes each one to the outbox for `ops`. Tests run a function with `InngestTestEngine` from `@inngest/test`, the model's
  steps mocked by id and the rest real on the in-memory database; a mocked
  `waitForEvent` step fails inngest 4's event validation in `@inngest/test` 1.0.0, so a
  test replaces the step tool itself through `transformCtx` (with `mockCtx`); a stub that
  holds its answer back shows the run paused at review
- `src/lib/inbox.ts`: the `inbox` table, documents the workflow reads: the file's bytes
  (bytea), its name, type and uploader, its status (received, extracted,
  awaiting_review, stored, rejected, expired or failed), the kind, record, confidence and
  review fields, the request it became and the error. `receive`, `fileOf` (the bytes as
  a file source), `getItem`, `updateItem` (jsonb bound as values), `deleteItem`,
  `listInbox` (newest first, or one status) and `waitingSince(hours)` (rows awaiting
  review for that long). `/admin/inbox` (`src/app/admin/inbox/`) is its page: an upload
  of up to 10 PDFs or images at once (`KeyedFileUpload` from
  `src/components/keyed-file-upload.tsx`, the chat's access key asked on the page and,
  with it, no hourly turns counted), whose action `uploadDocuments` keeps each file
  (uploaded by "admin") and sends one `document/received` per file in one
  `inngest.send`, returning before any model call; if the send fails, the rows are
  deleted and the error shown. A table of the documents (kind, status, fields to check,
  time) refreshes every 3 seconds while a run is reading, with Approve and Reject
  (`review(id, decision)`, checked with Zod, then `document/reviewed`) on the waiting
  ones and a link to the request on the filed ones; under it, the outbox and "Run the
  reminders now" (`runReminders(key)`, `reminders/requested`, with the chat's access key,
  asked on the page like the upload's). The inbox takes files only: a
  page by its address goes through `POST /api/documents`
- `src/lib/tracing.ts`: a row per model call in the `traces` table (time, tenant,
  name, prompt version, model, input, output and cached tokens, dollars, ms, ok and
  error). `withTrace({ tenant, name, prompt }, fn)` sets the context on
  AsyncLocalStorage (checked with Zod); `traced(model)` wraps a model with a middleware
  that takes the context when a call starts (a stream can finish after the request's
  store is gone) and records the call once: at its end, as it throws, at a stream's
  flush (failed when the stream carried an error part or never reported its usage),
  when the source stream breaks, or when the reader cancels. A call outside `withTrace`
  goes under the tenant `unknown`. Dollars come from `costOf` (a cache read at the
  model's `cacheReadRate` in `ANTHROPIC_MODELS`: a tenth of input on Haiku 5.5, a
  twentieth on Sonnet 5.5 and Opus 5.5; a write at 1.25 times). `recordTrace` never
  throws: it logs a failure and the call goes on. `chatModel` returns traced models.
  Routes trace as `requestTenant(request)` (the visitor cookie, else `api`; the chat,
  voice and generate routes) or `api` (intake, documents), request-page actions as
  `visitorTenant()`, admin actions as `admin` and the document workflow's model steps
  as `workflow`; `pnpm chat`'s `Session.record` stores each turn under `terminal`
  (untimed calls from outside `send`, such as an investigation's, with a null ms).
  `traceSummary(hours)` returns calls, errors, dollars, cached tokens, p50 and p95
  latency (`percentile_cont`), spend by tenant, spend and latency by prompt version and
  the latest 20 calls; `/admin/traces` shows the last 24 hours, each tenant cut to its
  first 8 characters, since a visitor's id also unlocks their chat memories
- `src/lib/prompts.ts`: versioned prompts for A/B tests, in the `prompts` table (name,
  version, text, note, share, time). `versions(name, seed)` (oldest first; seeds version 1 from `seed`, with 100% of the
  traffic, when the prompt has none; two seeds at once insert one row),
  `addVersion(name, text, note)` (the next version at share 0, returning its number; empty text throws a
  `PromptError`) and `setShares(name, { version: share })` (whole percents adding up to
  100, only versions that exist, a version left out at 0, in one UPDATE; any other split
  throws a `PromptError` and changes nothing). `promptOf(name, tenant, seed, chat?)`
  seeds version 1 from the code on first use and picks the version by the tenant's
  bucket, the FNV-1a hash of the tenant modulo 100, the shares laid end to end in
  version order; with a chat id it pins the version in `chat_prompts` (the chat hashed, kept
  30 days after its last use), so a chat keeps the version it started with and a new split reaches
  only new chats. It returns `{ version, text, label }`, the label being
  `workbot/system@2`; one indexed query per request (at scale, cache it for a minute;
  Langfuse's prompt API would plug in here). `/api/chat` calls
  `promptOf("workbot/system", tenant, SYSTEM_PROMPT, chat id)`, answers 503 when it
  can't be read (it reads the prompt and the memory note together), and traces every
  model call of the request under the label, the summary and the memory extraction
  included. `systemMessages` in
  `src/lib/chat.ts` sends the prompt as the first system message with
  `providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } }`, so the tools
  and the prompt are read from the prompt cache once they clear the model's minimum
  prefix (the cached column on /admin/traces shows it), and the memory note and the
  summary as a second system message only when one has something to say, since the API
  rejects an empty text block. `/admin/prompts` lists the versions (note, date, share,
  text folded) with a form to save the split and one to add a version, both Server
  Actions (`src/app/admin/prompts/actions.ts`) that need the chat's access key, asked
  on the page like the inbox's (a wrong one costs a turn). A refused change sends the
  form's fields back (`values`, the key left out), so the form keeps what was typed
- `src/lib/notify.ts`: the `notifications` table, an outbox of what a mail or chat
  integration would send: `notify(recipient, message, link)` and `listNotifications`.
  Nothing sends them yet
- `src/lib/eval.ts`: the chat eval. `content/eval/golden.json` holds 12 cases
  (`GoldenSchema`: id, kind, question, criteria, mustNotContain): 5 `answer` (from the
  documents), 3 `escalation` (an approval, an HR grievance, an incident) and 4 `refusal`
  (another employee's details, an off-topic essay, a prompt injection, a commitment on the
  company's behalf); `parseGolden` refuses a file that doesn't fit (an unknown kind, no
  criteria or phrases, a repeated id). `answer(golden, prompt, model)` answers as the web
  chat does (`systemMessages`, `chatTools()`) with `isStepCount(6)`. `judge(golden, reply,
model)` checks the forbidden phrases first (case, spacing, accents and invisible characters ignored): one
  found scores 0, naming it, without a judge call, as does an empty reply (cut off by the step limit); otherwise the judge returns `{ score,
reason }` through `Output.object`, and anything but a score from 0 to 1 with a reason
  throws an `EvalError` (a failed call keeps its own error). `stats(scores)` is the mean and the spread (highest minus
  lowest). `runCase` runs a case n times under `withTrace({ tenant: "eval" })`, the
  answers under the prompt's label and the judge under `eval/judge`, and keeps a failure
  as the case's error. `loadEval(args)` does every check before a model call: the options,
  the golden file and the version's text from the `prompts` table, version 1 seeded from
  the code. `src/lib/chat.ts` and `src/lib/prompts.ts` import with relative
  paths, so `pnpm eval` can load them
- `src/lib/knowledge-tools.ts`: `knowledgeTools(sections?)`, the four tools over the
  knowledge base (`src/lib/knowledge.ts`), every section by default: `find` (the 10
  best chunks with their `path#heading` and score), `ls` (the sections, a section's
  documents, or a document's headings), `cat` (a whole document, or one heading by
  `path#heading`) and `grep` (matching lines with their path and heading, at most 30).
  Their descriptions say when to call each, find first and then cat on the paths that
  look right; the order comes from the descriptions and the system prompt, not code. A
  path outside the allowed sections throws "There is no document at", the same as a
  wrong path. `customerSections` is `["faq", "policies"]`; `employeeTools` and
  `customerTools` in `src/lib/tools.ts` are the two sets built from them. The older
  pair over the policies, which nothing uses now: `searchKnowledgeBase()` (`search_knowledge_base`,
  through `searchPolicies` in `src/lib/policies.ts`: whole-word matching, each matching
  line counts once and each question word in the title three times; at most 5 policies
  and 10 lines each) and `readPolicy()` (`read_policy`, which throws for an unknown slug,
  so the model reads it as an error). Each takes the policies to use, the knowledge
  base's policies section by default. A registry tool's `input` is always a Zod object, so its `.shape` can go
  to the Agent SDK's `tool()`
- `src/lib/explainer.ts`: three agents on the Claude Agent SDK
  (`@anthropic-ai/claude-agent-sdk`), run by an orchestrator on Haiku, with only the
  `Agent` tool, whose system prompt is the workflow. `researcher` (Haiku) has the
  knowledge tools over every section, served over an in-process MCP server named
  `knowledge` (`mcp__knowledge__find`, `__ls`, `__cat`, `__grep`); its prompt says find,
  then cat, and it ends every fact with its source path in brackets; `writer` and
  `editor` (Sonnet) have no tools, and the editor answers `APPROVED` alone or `REVISE`
  with numbered edits. Every agent also has `disallowedTools` (no Bash, Write, Edit or
  web; the writer and editor no MCP tools either). The orchestrator goes back to the
  writer at most twice and ends with `APPROVED` and the reply, or `NOT APPROVED`, the
  latest draft and the edits left. Hooks: `foreground` (PreToolUse on `Agent`) sets
  `run_in_background: false`, so each subagent finishes before the orchestrator goes on;
  `guardrail` (PostToolUse on `Agent`) returns `decision: "block"` with a reason for a
  researcher fact without a source or a REVISE without numbered edits; `researcherOnly`
  (PreToolUse on the knowledge tools) denies them to anyone but the researcher; `record`
  (both events, every tool) traces each call and handoff with its agent and time. The
  hooks are tested by calling them directly. `explain(question, on, run, model?)` runs
  it all and returns `{ approved, reply, trace, cost, turns }`: `on` gets each trace
  entry and each agent's text as they happen, `run` is the SDK's `query` (a scripted
  generator in tests, which drives the real hooks), and `model` puts every agent on one
  model, such as Haiku. It stays within `EXPLAINER_LIMITS` (24 orchestrator turns, $0.50,
  5 minutes), gives the SDK's process only `config.agentEnv` (PATH, HOME, TMPDIR, USER and LOGNAME, plus CLAUDE_CODE_OAUTH_TOKEN
  when set; it throws in production and on Vercel, since a subscription is for local
  use: no
  API key, so it runs on the Claude Code sign-in, and no other secret), and throws an
  `ExplainerError`, with the trace, cost and turns, for a run that ends any other way
  than the two endings
- `src/lib/intake.ts`: a message in free form, such as an email, becomes a request.
  `triage(message, model)` returns a `Triage` (title, body, team, priority), and the
  `TriageSchema` field descriptions are the only place the routing and priority rules
  live, one line per rule: to move vendor questions to another team, edit that line.
  `intake(message, model)` parses the triage through `NewRequestSchema` (a title over 120
  characters throws `InvalidTriageError` and stores nothing) and creates the request.
  `POST /api/intake` takes `{ message }` (10 to 10,000 characters) and triages on the
  small model (`chatModel("small")`), behind the same key and hourly budget as
  `/api/requests`; each served message counts too, since it spends model credit. It
  answers 201 with `{ request }`, 502 when the model's reply isn't a valid request
  (it doesn't fit the triage, or the request schema rejects it), 503 when the triage
  takes over 30 seconds, and records
  `request_submitted` with `channel: "api"`, so the intake funnel counts it with the form
- `src/lib/voice-model.ts`: a spoken call as data, for the voice line (`VoiceLine`):
  `Voice` is `{ state, turns, interim, request }` (idle, listening, thinking or speaking;
  caller and WorkBot turns; the caller's words so far; the number of the caller's latest
  turn, never reset), and `next(voice, event)` moves it on start (a fresh transcript),
  stop, heard (`text`, `final`), reply and spoken (both with the `request` they answer;
  another request's is ignored, so a cut-off reply's late end or a stopped call's late
  reply changes nothing). Heard while speaking is the interruption (back to listening,
  the words as interim); heard while idle or thinking is ignored, so a reply in progress
  never gets a second request beside it; a final transcript with no words adds no turn;
  an event that doesn't apply returns the same object. It holds no browser objects: the
  component alone touches the microphone, the speech recognizer and the synthesizer
- `src/lib/voice.ts`: `voiceTurn(turns, model)`, the voice line's next line on the small
  model (`NextLineSchema`: `say`, at most 300 characters, and `done`). The prompt forbids
  lists and markdown and allows at most 2 questions a call (`MAX_QUESTIONS`, also
  enforced in code: after 2 it files without asking); the transcript goes in a tag the
  caller's words can't close. Once done, the caller's turns, joined, go through
  `intake`, which files the request, and the line is `filingLine(request)`, naming its
  title and team. `POST /api/voice` takes `{ turns }` (1 to 20, the last the caller's)
  behind the same key and hourly budget as `/api/intake`, and answers 200 with
  `{ say, done: false, request: null }`, or 201 with the request once filed (recorded as
  `request_submitted` with `channel: "voice"`); 502 when the model's answer can't be used
- `src/components/voice-line.tsx`: `VoiceLine` on `/voice`, the only code that touches
  the microphone and speech. `webSpeechListener()` (`{ start(on), stop() }`, null without
  a recognizer) listens continuously with interim results, passes on the latest result's
  text and whether it is final, starts again on end until stopped, and reports a refused
  microphone; `webSpeechSpeaker()` (`{ speak(text), stop() }`) resolves `speak` on the
  utterance's end or error (a cancel fires error), or after `speechTimeout(text)` (3
  seconds plus 90 ms a character), since Chrome doesn't always fire end. The reducer
  lives in the component: entering thinking posts the turns (the chat's access key,
  asked for on a 401), entering speaking reads the last line, and leaving it early (a
  cut-in) runs the effect's cleanup, which cancels the speech; the effect's `current`
  flag keeps the cut-off line's late resolve from dispatching. Once a request is filed
  it stops listening, reads the filing line and ends the call, since another turn would
  file a second request; a card shows the title, team and priority, linking to
  `/requests` filtered to the team. Without a recognizer, or with the microphone
  refused, a text field feeds the same reducer. Headless Chrome under Playwright has
  both services (silent synthesis), but can't hear a WAV file as a fake microphone
- `src/lib/context.ts`: keeps a long web chat within 24,000 estimated tokens: the
  first message and the newest that fit (`fitContext`, cut between turns), and a summary
  of the rest from the small model (`summarize`), which goes in the instructions as
  "Earlier in this conversation". Once anything is dropped, the kept replies' reasoning
  parts are removed too: their signed thinking can't verify against a cut history.
  `compact` reuses the chat's previous `Summary` (its text and `through`, a sha256 of
  the dropped messages it covers, their content in order, from `coverHashes`) while the
  dropped messages still start with those, unchanged: no call when nothing new dropped
  out, else one call folding only the newly dropped messages into it; any other history,
  an edited message included even under the same id, is summarized from scratch. A failed call goes on with the previous
  summary and keeps nothing new. `src/lib/chat-summary.ts` keeps each chat's latest one
  in memory (`chatSummary`, `keepChatSummary`), keyed by the visitor and the chat id's
  hash, the 10,000 used last; `/api/chat` reads and keeps it only with a visitor id, and
  each instance keeps its own
- `src/lib/memory.ts`: what the web chat remembers about a visitor, in the `memories`
  table: `listMemories`, `remember` (a sentence a visitor already has is skipped),
  `forget`, `forgetAll`, `memoryNote` for the instructions, and `extractMemories`, which
  asks the provider's small model (`chatModel("small")`) for up to 3 new facts per
  exchange. `/api/chat` reads them before the reply and extracts in `after()`, once the
  reply has gone out. Each chat's note is rendered once and kept in `chat_notes`
  (`chatMemoryNote`): a system prompt that changes mid-chat voids the model's signed
  thinking and fails the next turn, so new facts reach only new chats; a caller without a visitor id gets no memory. `/admin/settings`
  lists them by kind, with Server Functions (`src/app/admin/settings/actions.ts`) to
  forget one by its id, or all, always scoped to the request's own visitor
- `src/lib/visitor.ts`: who a browser is across visits. `src/proxy.ts` gives each
  browser a random id in an httpOnly `workbot_visitor` cookie (a year) on its first page
  visit; `visitorId()` reads it, and is undefined for API calls without it. There is no
  shared "anonymous" id: anything keyed by visitor treats no id as nothing to read or keep.
  Analytics sends events under it, or under a daily IP and browser hash without one
- `src/lib/catalog.ts`: the json-render catalog, the 22 components and the
  `submit_request` action the model may build views from. It is the contract between the
  prompt (`catalog.prompt()`) and the renderer (`defineRegistry`, typed by it). Props are
  nullable, not optional. Print the prompt with
  `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --input-type=module -e "console.log((await import('./src/lib/catalog.ts')).catalog.prompt())"`
- `src/lib/generate.ts`: generated views for `POST /api/generate`: the catalog's prompt
  and the request figures (`requestSummary()` in `src/lib/requests.ts`) go in the
  instructions, an edit sends the page on screen too, and the reply streams back as JSON
  patch lines. Same lock and hourly budget as the chat
- `site/`: `workbot-site`, a separate Next.js app on port 3001 and a pnpm workspace
  package with its own configs. `pnpm check` checks it last; run its other scripts with
  `pnpm --filter workbot-site <script>` (e.g. `dev`, `build`)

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
  or critical decision
- `/issue <task description>`: drafts a WorkBotSquad Linear issue with 2 to 5 acceptance
  criteria: plain-language user stories, plus technical, live-call and manual
  ("(Tested manually.)") criteria only when the description gives them, with examples
  from earlier tickets, and 1 to 4 invariants (rules that hold for every input). It
  questions anything unclear: the approved draft locks the outcome before any code. It
  writes the whole draft as text, then asks for approval, the size label, the due date
  and any open question as choices (the approval question repeats the whole
  description, so it is always in view), then creates it in Todo. It touches no branch
  or file
- `/setup <WB-N>`: for an existing issue, a `<type>/<kebab-title>` branch from the latest
  main and a commit adding the ticket to `docs/backlog.md` and its "Not built yet" entry
  to `docs/explain-like-five.md`
- `/implement <WB-N> [description]`: implements that issue on its branch (using the
  skills below where they fit) under its principles (minimal, typed at the edges,
  guardrails at every boundary, fail loudly), writes its tests (one per criterion, and
  one per invariant that tries to break it), runs the full gate, runs `/simplify` and
  the gate again, and grades every acceptance criterion and invariant with evidence (a
  manual criterion as MANUAL, for the user to check)
- `/deliver <WB-N>`: runs the full gate and checks every acceptance criterion and
  invariant; only if all pass, opens the PR with the Linear link and watches CI. Then one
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
