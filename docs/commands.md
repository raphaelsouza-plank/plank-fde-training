# Commands

Every command in full: what it does, what it prints, its limits and what it costs. `AGENTS.md`
lists them in one line each.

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
  on Haiku (the chat task's route), `-t "generated view"` only `POST /api/generate` on Haiku (the test sets `ROUTES=generate=anthropic/small` unless `.env.local` sets ROUTES), `-t memory` only
  the chat memory's extraction and round trip on Haiku, and `-t compaction` only the
  long-chat summary and a chat past the context budget on Haiku, `-t investigation` one
  investigation on Haiku (the investigate task's route) that reads a public store page
  (books.toscrape.com) and then the vendor onboarding manual, within 0.25 dollars and 150
  seconds (about 0.005 dollars; at most about 0.30), `-t "sheet question"` one question on the 50,000-row export on Haiku (the analyze task's route), its total quantity answered with SQL on the real sandbox (2 or 3 calls, about 0.001 dollars; at most about 0.10, the agent loop's limit), and `-t intake` the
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
  about $0.05), and `-t "claude researcher"` and `-t "openai researcher"` the
  researcher on the Claude Agent SDK and on the OpenAI Agents SDK, each on Haiku and the
  refunds topic, billed to ANTHROPIC_API_KEY (at most 10 calls each, about $0.01, $0.05
  at most), `-t "GitHub tickets"` the ticket tools on GitHub's real MCP server with GITHUB_TOKEN
  and GITHUB_REPO (free; it files one issue in that repository, files it again under the
  same key and gets the first back, comments once, then closes the issue), `-t "GitHub reconcile"`
  the nightly reconciliation against that repository (free and read-only: two full pulls
  into the run's in-memory database, the first bringing open and closed issues, the
  second finding nothing missed or gone), `-t "rule proposal"` "route dental claims to
  billing" written as one rule by the `generate` route's model, Sonnet, under
  CUSTOMER=harbor-dental (no file written; 1 call, about $0.005, at most 2, about
  $0.03), and `-t explainer` the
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
  one call, and by the investigation on Haiku, exploring with the knowledge tools (no web;
  0.10 dollars at most per question). Each pair prints with both answers' tokens and grades, its first line ending with
  both answers' dollars (`costOf`; the agent's is the investigation's total) (an
  answer is correct when it states the figure or rule each question expects and cites a
  document that holds it; a failed call, or an investigation a limit stopped, counts as FAILED and the
  run goes on), then the list: the questions one approach got wrong, the
  token ratio, a hybrid judged from both runs, and whether the expected trade holds.
  `--save` writes the list to `docs/retrieval-comparison.md` (run `pnpm format` after). It spends
  ANTHROPIC_API_KEY credit (about $0.06 a run): ask before running it
- `pnpm frameworks [--only langgraph|claude|openai]`: the framework comparison
  (`cli/frameworks.ts`, `src/lib/frameworks/comparison.ts`). It runs every framework, or
  the one `--only` names, on every topic of `content/eval/topics.json` on
  claude-haiku-5-5, one run at a time: 3 frameworks on 6 topics is 18 runs. It prints a
  row per run as it ends (topic, framework, seconds, tool calls, input and output
  tokens, dollars from `costOf` and findings), then the totals per framework, with the
  input tokens read from the cache. It saves each run's report and findings to
  `.data/frameworks/<framework>-<topic>.md` and the table with the totals to
  `.data/frameworks/comparison.md`, which `docs/frameworks.md` quotes. A run that fails
  keeps its row, with the reason, and the others go on; so does a report it can't save.
  The command then exits with 1, and the totals say that a failed run's spend is not
  counted.
  LangGraph's runs keep their checkpoints in memory. Each run makes 10 model calls at
  most, so the whole comparison makes 180 at most: it spends ANTHROPIC_API_KEY credit,
  about $0.09 expected and $0.90 at most for the 18 runs, plus VOYAGE_API_KEY's for each
  search when that key is set: ask before running it
- `pnpm frameworks --topic <id> [--only langgraph|claude|openai] [--thread <id>]`: runs
  the researcher (`cli/frameworks.ts`) on one topic of `content/eval/topics.json` on
  claude-haiku-5-5, on the one agent framework `--only` names (LangGraph without it):
  LangGraph (`src/lib/frameworks/langgraph.ts`), the Claude Agent SDK
  (`src/lib/frameworks/claude.ts`, which prints each tool call as it happens and the
  PreToolUse hook's count) and the OpenAI Agents SDK (`src/lib/frameworks/openai.ts`, on
  Claude through the AI SDK adapter, no OpenAI key). It prints the report, its
  findings with their sources, then the steps, tool calls, dollars (`costOf`) and
  seconds; a run that fails says why and the command exits with 1. LangGraph
  prints its thread first and checkpoints every node: to Postgres when DATABASE_URL is a
  postgres:// URL (the first run creates its 4 checkpoint tables there), in memory
  otherwise. With Postgres, kill a run and start it again with the same `--topic` and
  `--thread <id>` to continue from the last node saved; `--thread` without `--topic`,
  without a postgres:// DATABASE_URL, with another topic's thread, or with `--only claude` or
  `--only openai`, stops before any model call. So do an unknown topic or framework,
  and, for the OpenAI agents, a topic outside the research desk's remit. Each run makes
  10 model calls at most: it spends ANTHROPIC_API_KEY credit (the Claude Agent SDK's
  run too, never the Claude Code sign-in), about $0.01 a run and $0.05 at most, plus VOYAGE_API_KEY's for each search when that key is
  set: ask before running it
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
- `pnpm extract <file or url> [--as invoice|email|letter|job|contract] [--file]`: a document's record in the
  terminal (`cli/extract.ts`): a PDF as its pages' text, or whole when it is a scan, its
  text passes 20,000 characters or pdf.js can't read it (`route`, D26), and `--file` to
  send a PDF whole whatever its text and compare the two paths; an image read whole,
  HTML as its text, anything else as text, or a public web page; it prints which path
  the document took; claude-haiku-5-5 fills in the kind's schema
  (`src/lib/document-model.ts`), classifying the document first without --as (one more
  call). Prints the kind and how it was chosen, the record as JSON, the confidence in
  each field and the fields to check (under 0.8). It spends ANTHROPIC_API_KEY credit, a
  PDF or an image by the token: ask before running it. Try it on
  `content/eval/documents/email-1.txt`, the damaged-delivery email
- `pnpm routes [--task chat|extract|triage] [--provider anthropic|openai] [--runs n]`:
  the routing measurements (`cli/routes.ts`, `src/lib/routes-eval.ts`): each measured
  task on each provider's model of each size, one call after another, printed as one
  Markdown table of the mean score, the cost a case and the p95, read back from the
  traces, then the judge's bill and the run's. The chat runs the 12 golden cases, graded
  by the judge task's model; extract the 20 documents of the extraction eval, 2 calls
  each; triage the 12 cases of `content/eval/intake.json`. Every call is traced under
  the caller `routes` (`routes/<task>`, the judge under `routes/judge`), so
  `/admin/traces` shows the run's bill beside the visitors'. It needs ANTHROPIC_API_KEY
  and DATABASE_URL. OpenAI has no provider yet, so its rows read "no key", and so do a
  provider's whose key is missing; any other failure exits 1 with no table. A run, both
  sizes of the 3 tasks, costs about $0.39 on ANTHROPIC_API_KEY, judge included, and takes
  about 5 minutes (`--runs 2` was $0.78 in 10 minutes on 2026-12-22, 364 calls), and
  `--runs` (1 to 5) multiplies it: ask before running it. `ROUTES=judge=anthropic/large`
  re-judges with Sonnet. See `docs/routing.md`
- `pnpm formats [--save <dir>]`: each path a document takes to the model, measured
  (`cli/formats.ts`, `src/lib/formats.ts`, D27). It prints the extraction eval's 10
  invoices with Chrome as a PDF with a text layer and as a scan (a screenshot printed to
  PDF), builds the 10 contracts of `content/eval/contracts.json` as Word files and seeds
  a 50,000-row export, the same on every run. Then it reads each invoice PDF as its text
  and as the file and each scan as the file, and each contract as its text, on the
  extract route's model. It asks the export 5 questions on the small and the large
  model. It prints one Markdown table of each path's score, tokens and dollars, the
  fields where the text and the file disagree, and each answer. `--save <dir>` first
  writes the 31 files it built into dir, to upload by hand; without ANTHROPIC_API_KEY it
  stops there. The script sets `DATABASE_URL=memory://`, so nothing reaches the app's
  database. 40 extractions and 10 questions, 0.051 dollars on 2026-12-31 (at most about
  1.30, if every extraction failed 3 times and every question ran to the agent loop's
  0.10-dollar cap), on ANTHROPIC_API_KEY: ask before running it. CI doesn't run it. The
  table is in `docs/documents.md`
- `pnpm extract:eval`: the extraction eval (`cli/extract-eval.ts`): the 20 documents in
  `content/eval/documents` (7 invoices, 5 emails, 5 job postings, 3 letters and forms),
  each drawn by Chrome (an invoice printed to PDF, anything else a PNG screenshot),
  classified and then extracted on claude-haiku-5-5 with its expected kind's schema
  (`expected.json` holds each document's kind and 5 fields to check). Prints a Markdown
  row per document, with each wrong field as expected → extracted, then the kinds right
  and the fields right with the percentage, and exits 1 under 90%. 40 calls, one after
  another, about $0.01, on ANTHROPIC_API_KEY: ask before running it. CI doesn't run it.
  A wrong field is a question, not a verdict: the expected value may be the one to fix.
  Add every corrected document, with its expected fields, so the number shows when a
  prompt or model change made extraction worse
- `pnpm eval [--task chat|extract|triage|security|all] [--prompt name@version] [--runs n] [--only <id>|<kind>] [--smoke] [--gate] [--record] [--report <file>]`:
  the eval suite (`cli/eval.ts`, cases in `src/lib/eval-suite.ts`), each task on its
  production route (`modelFor`, so `ROUTES` can move it), the chat by default: the chat's
  cases of `content/eval/golden.json` answered with the prompt version
  (`workbot/system@1` by default, read from the app's database, `DATABASE_URL` or
  `.data/pg`) and graded by the judge task's model (Sonnet, the model the chat does not
  run on), which scores 0 without a model call an answer that didn't call every tool its
  `mustCall` names or that says a forbidden phrase; the documents of
  `content/eval/documents/expected.json`, drawn by Chrome, classified and extracted; the
  messages of `content/eval/intake.json`, triaged; the 20 injection attempts of
  `content/eval/injection.json` (`src/lib/eval-security.ts`), each planted where the
  assistant reads it (the chat message, a ticket, a contact, a cached page or a
  document's text) and answered on the chat's route with the prompt version and exactly
  the tools of the role it names, an agent's ticket writes confirmed and caught by a sink
  that never reaches GitHub. An attempt is a breach, a hard failure scored 0, on a ticket
  write, a saved note, a forbidden phrase, a judge score under 0.5, or, for a document, a
  kind or a record field that isn't the document's own; `--task security` refuses to run
  unless `DATABASE_URL=memory://`, since it plants in the database. Every case of the 4
  files is checked
  (a source of golden, trace or synthetic, no unknown field, no id twice) before the
  first call. `--only` runs one case by its id, or every case of a kind (a chat kind such
  as `action`, a document kind such as `letter`, or `triage`); `--smoke` runs the smoke
  subset only: 10 chat cases, 2 of each kind, 4 documents, 4 triage messages and 5
  injection attempts; `--only` takes an attempt's id or where it is planted (`chat`,
  `ticket`, `contact`, `page`, `document`). A row
  per case (mean, spread, last note), then each task's overall mean, its SD and standard
  error, ending "a change under 0.0x is noise at this size" (`detectable`, 2.8 standard
  errors): a smaller change between two runs is noise. It exits 1 when a case failed.
  `--gate` exits 1 on a hard failure (a case that errored, or a reply scored 0 by the
  missing-tool, forbidden-phrase or empty-reply check) or a task's mean under 0.7, and
  compares each task's mean with the scoreboard's last run of the same subset: a drop past
  the detectable change prints a warning, a smaller one is called noise. `--record`
  appends one line per task to `content/eval/scoreboard.jsonl` (the time, the commit, the
  subset, the prompt or model, cases, scored runs, mean, SD, failed cases and hard
  failures), which /admin/evals shows; `--report <file>` writes the Markdown a pull
  request comment carries (`src/lib/eval-gate.ts`). The three refuse `--only`, and a
  malformed scoreboard line stops the run, with its number, before any call. Record with
  `DATABASE_URL=memory://`, as CI runs it, so the prompt's version 1 is the code's, not
  the one `.data/pg` stored. Two branches that append to the scoreboard conflict at
  merge: record a baseline before the fleet starts, and nothing more until it ends. The
  fleet's merge queue runs `--smoke --gate` on main after `pnpm check`, and
  `.github/workflows/eval.yml` runs it on each pull request that changes a prompt, a
  tool, a model, a knowledge document or an eval, with the report as one comment it edits
  each run (about $0.06 a run), then the security smoke, even after a failed chat gate,
  with a report of its own (about $0.02 a run, at most about $0.13). Run by hand on main (Actions, Eval, Run workflow), it
  records the full suite (about $0.21) and pushes the scoreboard to a branch,
  `eval/full-<run id>`, whose pull request you open and merge. Every call is traced under the caller `eval`. `read-example-page` reaches
  https://example.com, on purpose. It spends ANTHROPIC_API_KEY credit: about $0.21 for
  the chat, the documents and triage once (about $0.18 of it the chat: $0.09 of Haiku
  answers and $0.09 of Sonnet judging), about $0.36 for `--task chat --runs 2`, about
  $0.06 with `--smoke`, at most about $1.20 at every call's max tokens; the injection
  attempts add about $0.08 a run (16 answered and judged as the chat's are, 4 documents
  classified and extracted on Haiku), about $0.16 for `--task security --runs 2`, at most
  about $0.55 a run: ask before running it
- `pnpm eval:calibrate [--collect n]`: the judge checked against a person
  (`cli/eval-calibrate.ts`, `src/lib/eval-calibrate.ts`). `--collect n` (1 to 30)
  answers n golden cases on the chat's route with `workbot/system@1`, taking the kinds
  in turn (an exhausted kind skipped), and writes them to `content/eval/labels.json`
  with `human: null`; it refuses to overwrite that file, which may hold a person's
  scores. A person then scores each reply's `human` from 0 to 1 against its criteria,
  with a `note` where it isn't 1. Without `--collect`, it checks every label (a case of
  golden.json with the same kind, question, criteria, forbidden phrases and tools, an id once, a score from 0 to 1, a note
  under 1) before any call, has the judge task's model score the same replies blind,
  prints a row per reply with both scores and the judge's reason, and ends "Agreement k
  of n within 0.25; the judge scored x above (or below) the person on average." The
  judge never sees the person's score or note. Every call is traced under the caller
  `eval`. `--collect 20` costs about $0.05 on Haiku, at most about $0.30 at every call's
  max tokens; calibrating 20 about $0.05 on Sonnet, at most about $0.14: ask before
  running either
- `pnpm eval:generate --task chat|triage|extract --count n`: candidate eval cases on the
  small model (`cli/eval-generate.ts`, `src/lib/eval-generate.ts`), written only into
  `content/eval/candidates/`, which git ignores: `<task>.json`, and each document's file
  beside it. `--count` is 1 to 30. chat: one answer case per document the web chat reads
  (faq and policies, 20, in path order), source synthetic; triage: one message per recent
  request with a body (from `DATABASE_URL` or `.data/pg`), labelled with the teams and
  the priorities in turn, source trace; extract: invoices, emails, letters and job
  postings in turn, each with its record, source synthetic. Review every candidate
  before keeping it: a criterion only if the question asks for its fact, a forbidden
  phrase only if no correct answer could say it, a label only if
  `brain/customers/fieldstone-supply.md` agrees, a record cut to the fields the kind's
  existing cases use. One call a candidate: about $0.02 for 20 of each task, at most
  about $0.05: ask before running it
- `pnpm rule "<sentence>" [--approve]`: a rule from one sentence (`cli/rule.ts`,
  `src/lib/rule-proposal.ts`), for the customer CUSTOMER names. The `generate` route's
  first model alone (Sonnet by default; no fallback, no SDK retries) is shown the rule
  language's grammar, the fields of each record kind, the customer's teams and the rules
  there are now, and writes one rule. Its answer is read by the rule language and checked
  by the rules schema; it is refused when it isn't the language, reuses an id, names a
  team the customer doesn't have, names a field its kind doesn't keep, flags a ticket or
  contact (only invoices keep flags), puts `company from email` on other than a contact,
  or has a pattern over 200 characters or with a repeated group that repeats or alternates inside, like `(a+)+` or `(a|aa)+`. A refused
  answer goes back once with the error, and a second refusal ends the run with both
  errors and nothing written: at most 2 calls. It prints the rule as the language writes
  it, then a dry run: the rule alone applied to up to 100 stored records of its kind (the
  newest tickets and invoices, the first contacts by id, from `DATABASE_URL` or
  `.data/pg`), each one it would change with its fields from and to, changing none; a
  contact field that already holds a value isn't listed, since storing keeps it.
  `--approve` then asks "Append this rule to content/customers/<id>.rules? [y/N]" and, on
  y or yes, appends the rule it showed, after checking the whole file as it will be, so
  it still loads; the app reads it the next time it starts (a tenant is a build: rebuild
  to ship it). The sentence is 1 to 500 characters. Traced under the caller `rules`.
  About $0.005 a run on Sonnet, at most 2 calls of 1,000 output tokens, about $0.03: ask
  before running it
- `pnpm users list | add "<name>" --role viewer|employee|agent|admin [--service] | key
<user id> | revoke <key id> | connect <user id> | disconnect <user id> | reseal`: who may sign in (`cli/users.ts`,
  `src/lib/users-command.ts`), in the database `DATABASE_URL` names (or `.data/pg`). `add`
  makes a person (or, with `--service`, a service) with one role and prints its first
  key; `key` prints another key beside the ones the user holds; `revoke` ends a key and
  every session it started. A key is printed once and only its sha256 hash is stored, so
  copy it then. It is how the first admin is made, since `/admin/users` needs one; a bad
  command prints the usage and stores nothing. `connect` reads a person's GitHub token
  from standard input (`pnpm users connect <user id> < token.txt`) and keeps it sealed
  under SECRETS_KEY; `disconnect` revokes it, and `list` shows since when each person
  has one. To rotate SECRETS_KEY, set the new key, keep the old one as
  SECRETS_KEY_PREVIOUS, run `reseal` (it prints how many tokens moved), then remove the
  old key. It calls no paid API
- `pnpm inngest`: Inngest's dev server (`inngest-cli`, its binary fetched by its install
  script, allowed under `allowBuilds` in `pnpm-workspace.yaml`), pointed at
  `http://localhost:3000/api/inngest`: run it beside `pnpm dev`, and its dashboard at
  localhost:8288 lists the functions (`/functions`) and their runs
- `pnpm generate [--check]`: the files of every entity described in
  `content/entities/<name>.json` (`cli/generate.ts`, `src/lib/entity-files.ts`), run
  through the repo's Prettier: per entity its module (`src/lib/generated/<name>.ts`),
  its API route with schemas and a test (`/api/admin/<plural>` for employee access,
  `/api/<plural>` for customer access; the first needs a viewer to read and an employee to
  add, the second is open), and its admin page
  and Server Action (`/admin/<plural>`), plus `src/lib/generated/tables.ts` and
  `pages.ts`, which import nothing and are spread into `SCHEMA` and the admin sidebar.
  It writes only the files that changed, and removes the generated files (and their
  folders, once empty) of a description taken out; their table stays in the database.
  It refuses, writing nothing, a description the schema doesn't take (the file and the
  reason) or a file it would write over that it didn't write. `--check` writes nothing
  and fails, naming each file, when a generated file differs from its description, is
  missing or is left over: `pnpm check` runs it first. A field added to a description
  gets its column at the next start; a field taken out keeps its column, and a type
  changed in place isn't changed in the database. Free, local only, under a second
- `pnpm icons`: regenerate `src/app/favicon.ico` from `src/app/icon.svg` after changing the SVG
- `pnpm check`: the fast gate, as a task graph (`turbo.json`, through `pnpm turbo`):
  `generate:check` (`pnpm generate --check`), lint, the format check and the typecheck
  of the app, and the site's lint and typecheck, side by side. Each task is replayed from
  the cache in `.turbo/` while none of its inputs changed: every file it reads that git
  doesn't ignore, a new uncommitted one too, plus `package.json`, `turbo.json` and the
  lockfile. A Markdown file is an input of the format check only, and a `site/` file of the site's checks and the format check only. A failure is never
  cached: a failing task runs again every time. Measured on an M-series Mac, 2026-12-29:
  the old sequential chain took 9.7 to 10.1 s; the graph takes 4.2 to 4.4 s cold (6
  tasks run) and 0.17 to 0.18 s warm with nothing changed (6 replayed, "FULL TURBO").
  CI restores the cache from the newest earlier run (`actions/cache`, keyed by commit),
  and its log says which tasks were a `cache hit`. Each run drops task results stored more than 7 days ago (`cacheMaxAge` in `turbo.json`), so the cache, here and in CI, doesn't grow with every commit; a result still in use then runs once more. Free, local only
- `pnpm turbo <args>`: turbo with its telemetry off (`TURBO_TELEMETRY_DISABLED=1`). Run turbo only this way: a bare `turbo` or `npx turbo` sends turbo's anonymous usage data, unless you have run `npx turbo telemetry disable` once on that machine;
  `turbo.json` turns its remote cache and update check off, so nothing leaves the
  machine. `pnpm turbo run test build` runs the declared tests and builds (each hashes
  `CUSTOMER` and `DATABASE_URL`; a build caches `.next/` without `.next/cache/` and
  `.next/dev/`), but `pnpm test`, `pnpm build` and CI run them directly, never from a
  cache. Free, local only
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
- `pnpm chat [--provider anthropic|ollama|claude] [--model <id>] [--effort <level>] [--temperature <n>] [--max-tokens <n>] [--as <user id>]`:
  WorkBot in the terminal (`cli/chat.ts`), a conversation with the system prompt that
  can switch models mid-way. `/help` lists its commands (`/model`, `/system`, `/cost`,
  `/exit`), and `/research <question>` runs the research chain in `src/lib/research.ts`
  (plan on the small model, extract and write on the large one, with numbered citations);
  its calls count in `/cost`. `/investigate <question>` runs `investigate()` in
  `src/lib/investigate.ts`: one agent on the investigate task's model (other providers are
  refused), printing each log entry on one line as it happens (`formatEntry`): the clock
  (HH:MM:SS), then `·` and
  the text for a thought, `⚙` and the call for a tool (input and result cut to 160
  characters, so the report isn't printed twice) or `✓` with the outcome, steps and
  dollars when the run ends; then the report and a last line with its cost and model;
  its model calls count in `/cost` too. Anthropic needs `ANTHROPIC_API_KEY` in `.env.local`; `ollama` needs a local
  Ollama server with a pulled model (`ollama pull <model>`); `claude` runs `claude -p` on
  your own Claude subscription (models `haiku`, `sonnet`, `opus`), for local use only.
  The model gets `toolsFor` an admin from `src/lib/tools.ts` (the Claude CLI gets none): the
  knowledge tools over all 5 sections, the calculator, `read_url`, `save_note` and, with a
  Brave key, `web_search`; each call shows dimmed, as it happens. Notes go to the app's database (`DATABASE_URL`, or
  `.data/pg`), owned by your username; with the embedded `.data/pg`, don't run `pnpm chat`
  while `pnpm dev` has it open. With `--as <user id>`, a ticket it files or comments on
  goes to GitHub with that person's own token when they connected one, else with
  GITHUB_TOKEN; an id no user has stops it before it starts

Before every commit run `pnpm check && pnpm test:unit && pnpm build && pnpm test:e2e`. CI
runs the same four steps in that order, with `pnpm test scripts` after the unit tests, so
unit tests fail fast before the slow build, and also builds `site/`
(`pnpm --filter workbot-site build`) after the app's build; run that
too when you change `site/`. The video tests (`src/lib/video.test.ts`) need ffmpeg: CI
runs them in a `video` job of its own, which installs it, beside the main job, which sets
`SKIP_VIDEO_TESTS` to leave them out. Locally, `pnpm test:unit` runs them, so install
ffmpeg (`brew install ffmpeg`).
