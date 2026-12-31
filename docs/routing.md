# Routing

Every model call in WorkBot names its task, and each task has its own routing table: an
ordered list of routes, a provider and a size, that the call tries in turn (per D17),
read from the settings, not written in code (per D22, [config](config.md)).
Measured on 2026-12-22, the small model, `claude-haiku-5-5`, scores as well as the large
one, `claude-sonnet-5-5`, on the chat, extraction and triage, for a fourteenth to a
twentieth of the cost and a faster p95. So those tasks run small first, with large behind
them for an outage. Only building a view and research run large first; the investigation runs small first, measured against delegation. OpenAI has no
provider yet: its rows read "no key".

## The differences

What changes between the two sizes WorkBot routes to. Prices are in dollars per million
tokens, from `ANTHROPIC_MODELS` in `src/lib/providers.ts`. The measured rows come from the
run below.

|                             | `anthropic/small`  | `anthropic/large`   | `openai/small`, `openai/large` |
| --------------------------- | ------------------ | ------------------- | ------------------------------ |
| Model                       | `claude-haiku-5-5` | `claude-sonnet-5-5` | none yet                       |
| Input price                 | 0.10               | 2                   | none                           |
| Output price                | 0.50               | 10                  | none                           |
| Cache read                  | 1/10 of input      | 1/20 of input       | none                           |
| Chat, cost a case, measured | 0.0006 dollars     | 0.0085 dollars      | no key                         |
| Chat, p95, measured         | 2.7 s              | 4.3 s               | no key                         |
| Extraction, cost a document | 0.0006 dollars     | 0.0119 dollars      | no key                         |
| Triage, cost a case         | 0.0002 dollars     | 0.0031 dollars      | no key                         |
| Scores on the three tasks   | 0.94 to 0.98       | 0.92 to 0.93        | no key                         |
| Tasks that run it first     | 6 of 9             | 3 of 9              | none                           |

## The layer

`src/lib/routing.ts` is the only code that maps a task to a model, and it holds no
routes: it reads them from the settings.

1. **The task.** A call site asks for `modelFor(task)`, one of chat, generate, research,
   investigate, summarize, extract, triage, read, judge and analyze. It never names a model id.
2. **The table.** `routes` in `content/defaults.json` gives each task its routes in
   order, such as `chat: ["anthropic/small", "anthropic/large"]`. A customer's file
   replaces a task's chain whole in `settings.routes` (Harbor Dental runs the chat on
   `["anthropic/large", "anthropic/small"]`). `resolve` in `src/lib/settings.ts` holds
   the order of the levels; a file with a task or route that doesn't exist stops the app
   as it loads.
3. **The override.** `ROUTES` (`task=provider/size` pairs, such as
   `ROUTES=chat=anthropic/large`) puts another route first for a task, over the
   customer's chain, without a deploy. A pair that names no task or no route fails the
   request with a 503 and the reason in the server log. It never falls back to a
   default.
4. **The chain.** The routes become one model. A call that fails with a transient error
   (a 5xx, a 429, a 408 or a 409, never a 400) goes at once to the next route with the
   same params. A stream falls back only before it starts.
5. **The trace.** Each model in the chain writes its own row in `traces`, a failed one
   with its reason, so `/admin/traces` shows which route answered and what it cost.

## What the person sees

Nothing, when the first route answers: the same chat, the same form, the same pages.
When the first route is down, the answer comes from the next one, a little slower and
at the large model's price. When every route is down, the chat says "WorkBot cannot
reach its model right now. Try again in a minute." and shows a Retry button, with the
message still on the page. The provider's own error never reaches the browser.

## Measured

`pnpm routes --runs 2`, run on 2026-12-22: each measured task on both sizes, twice. The
score is the mean over the cases, the cost is the run's dollars divided by the cases, and
the p95 is over every call of that row, all read back from the traces. 364 calls, none
failed, 0.78 dollars in all (the judge 0.0066 of it), in 10 minutes.

| Task    | Provider  | Size  | Model             | Score  | Cost a case | p95   |
| ------- | --------- | ----- | ----------------- | ------ | ----------- | ----- |
| chat    | anthropic | small | claude-haiku-5-5  | 0.95   | $0.0006     | 2.7 s |
| chat    | anthropic | large | claude-sonnet-5-5 | 0.92   | $0.0085     | 4.3 s |
| chat    | openai    | small | —                 | no key |             |       |
| chat    | openai    | large | —                 | no key |             |       |
| extract | anthropic | small | claude-haiku-5-5  | 0.98   | $0.0006     | 3.5 s |
| extract | anthropic | large | claude-sonnet-5-5 | 0.93   | $0.0119     | 3.7 s |
| extract | openai    | small | —                 | no key |             |       |
| extract | openai    | large | —                 | no key |             |       |
| triage  | anthropic | small | claude-haiku-5-5  | 0.94   | $0.0002     | 1.7 s |
| triage  | anthropic | large | claude-sonnet-5-5 | 0.92   | $0.0031     | 5.1 s |
| triage  | openai    | small | —                 | no key |             |       |
| triage  | openai    | large | —                 | no key |             |       |

What each score is:

- **Chat:** the 12 golden cases of `content/eval/golden.json`, each answered and graded
  from 0 to 1 by the judge task's model (Haiku in these runs, Sonnet since D18), under
  `routes/judge`, so the judge is never on the bill of the model it judges.
- **Extract:** the 20 documents of the extraction eval, a classification and an
  extraction each. The score is the share of expected fields that came out right, and 0
  when the kind was wrong, because the wrong kind means the wrong schema in the pipeline.
- **Triage:** the 12 cases of `content/eval/intake.json`, 0.5 for the right team and 0.5
  for the right priority.

What the scores establish:

- **They don't tell the sizes apart.** With the judge's spread, an SD of about 0.25 in an
  earlier run, over 24 graded answers, the standard error of a chat mean is about 0.05. So 0.95 and 0.92
  are the same number. An earlier run came out the other way, 0.83 small against 0.87
  large, and re-judged by Sonnet (`ROUTES=judge=anthropic/large pnpm routes --task chat
--runs 1`) it came out 0.91 against 0.88. The order flips from run to run and the gap
  stays under the error.
- **The cost and the speed do.** The large model costs 14 to 20 times as much a case on
  every task, and its p95 is slower on every task.
- **So the small model goes first** wherever the scores tie, with the large one behind it
  for an outage. Revisit the chat row when the set can tell the two apart: more cases, or
  harder ones.

## Each task's route

One row per task in `content/defaults.json`, the product's routes before any customer's; a test keeps them in step.

| Task          | First             | Behind            | Used by                                                          | Why                                                                                                                                                                                                                                                         |
| ------------- | ----------------- | ----------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chat`        | `anthropic/small` | `anthropic/large` | The web chat, voice, questions on a recording, `pnpm chat`       | Measured: 0.95 against 0.92, the same within the judge's error, at a fourteenth of the cost and 1.6 s faster at p95.                                                                                                                                        |
| `generate`    | `anthropic/large` | `anthropic/small` | Generated views                                                  | It writes a whole interface in one reply, where a weaker answer shows on the page; one call, capped at 4,000 output tokens. Not measured.                                                                                                                   |
| `research`    | `anthropic/large` | `anthropic/small` | `/research` in `pnpm chat`: extract and write                    | It reads many sources and writes the report the person keeps; the writing is the product. Not measured.                                                                                                                                                     |
| `investigate` | `anthropic/small` | `anthropic/large` | `/investigate` in `pnpm chat`: the one agent and its browse_site | Measured: one agent on the small model scored 0.99 against the analyst with 2 specialists' 0.98 (detectable change 0.02) on the 19 golden answer cases, at 0.0010 dollars a question against 0.0091 and 6.0 s against 12.4 (`docs/architecture.md`, Score). |
| `summarize`   | `anthropic/small` | `anthropic/large` | The chat summary, a recording's summary, the research plan       | Short, low-stakes output that nobody reads on its own; the chat keeps its messages when it fails. Not measured.                                                                                                                                             |
| `extract`     | `anthropic/small` | `anthropic/large` | Documents, uploads, `pnpm extract`, `pnpm scrape`, chat memory   | Measured: 0.98 against 0.93 of the fields right, at a twentieth of the cost; a person approves each document anyway.                                                                                                                                        |
| `triage`      | `anthropic/small` | `anthropic/large` | Intake, a document's kind                                        | Measured: 0.94 against 0.92, at a fifteenth of the cost and 3.4 s faster at p95, on a form the person is waiting on.                                                                                                                                        |
| `read`        | `anthropic/small` | `anthropic/large` | Recording frames, the browser agent                              | Many calls a run (a frame every 2 seconds, up to 15 browser steps), so the price multiplies; each step is small. Not measured.                                                                                                                              |
| `judge`       | `anthropic/large` | `anthropic/small` | `pnpm eval`, `pnpm eval:calibrate`, `pnpm routes`                | The model the chat does not run on, so it never grades its own model's answers (D18); `pnpm eval:calibrate` checks it against a person's scores.                                                                                                            |
| `analyze`     | `anthropic/small` | `anthropic/large` | A question on a sheet's page, answered with SQL                  | A few short queries and a sentence: the small model writes them, and every figure comes from a query it ran, which the page shows. Not measured yet.                                                                                                        |

## Why the judge runs on the large model

D18 (`brain/architecture/decisions.md`) supersedes the judge's row of D17. The chat
answers on Haiku, so a Haiku judge grades its own model's answers, and any blind spot
they share never shows in a score. Sonnet, the model the chat does not run on, grades
instead, with Haiku behind it for an outage. It costs about 20 times as much a judge
call, about 0.0026 dollars against 0.0001 (730 tokens in and 112 out on average). Before the model reads a reply, the judge scores 0 one
that says a forbidden phrase or skips a tool its case must call, so those never depend
on a model. `pnpm eval:calibrate` checks the judge against a person's scores in
`content/eval/labels.json`, which the judge never sees.

## What an OpenAI provider and its key would change

Today the openai rows are placeholders: `pnpm routes` prints them as "no key" and makes
no call, and the chain falls back only between Anthropic's own models, so an Anthropic
outage takes down every model feature. To fill them:

- **A provider:** `openai/small` and `openai/large` routes in `src/lib/routing.ts`, the
  models' prices in the price list, so their calls are billed in the traces, and
  `LLM_PROVIDER` accepting more than `anthropic`.
- **A key:** `OPENAI_API_KEY` in `src/lib/config.ts`, so `pnpm routes` measures the rows
  instead of printing "no key".
- **Then the measured table fills,** and a task could put an openai route behind its
  Anthropic ones, so an Anthropic outage falls back to another company instead of
  failing. That is the second provider on the architecture's list of what is missing.

## Running it again

`pnpm routes [--task chat|extract|triage] [--provider anthropic|openai] [--runs n]`,
with ANTHROPIC_API_KEY and DATABASE_URL. A run of the 3 tasks on both sizes costs about
0.39 dollars and takes about 5 minutes; `--runs` (1 to 5) multiplies both. It spends
credit: ask first. See `docs/commands.md`.
