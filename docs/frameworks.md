# Agent frameworks compared

WorkBot keeps its own agent loop for the product. The Claude Agent SDK stays on the
explainer, LangGraph.js is the framework for the first agent that must pause for a
person and resume, and the OpenAI Agents SDK is a pattern to copy, not a dependency.
The choice is decision D16 in [the brain](../brain/architecture/decisions.md#d16-agent-frameworks-our-loop-the-claude-agent-sdk-for-the-explainer-langgraphjs-to-pause-and-resume).

The researcher ran on each framework with the same instructions, the same 4 tools
(search, read_url, save_finding, write_report), the same limit of 10 model calls, 4,000
output tokens a call, and the same model, claude-haiku-5-5. Every topic in
`content/eval/topics.json` ran once on each framework, 18 runs on 2026-12-22, with
`pnpm frameworks`. Dollars come from `costOf`.

## The runs

| Topic           | Framework | Time   | Tool calls | Input tokens | Output tokens | Cost    | Findings |
| --------------- | --------- | ------ | ---------- | ------------ | ------------- | ------- | -------- |
| learning-budget | langgraph | 12.0 s | 11         | 20,748       | 2,192         | $0.0032 | 5        |
| stolen-laptop   | langgraph | 14.8 s | 12         | 28,466       | 2,744         | $0.0042 | 5        |
| expense-payment | langgraph | 13.7 s | 10         | 20,830       | 2,554         | $0.0034 | 4        |
| working-abroad  | langgraph | 12.9 s | 10         | 17,316       | 2,342         | $0.0029 | 5        |
| hardware-key    | langgraph | 15.6 s | 10         | 25,763       | 2,596         | $0.0039 | 4        |
| refunds         | langgraph | 12.7 s | 11         | 20,279       | 2,431         | $0.0032 | 5        |
| learning-budget | claude    | 12.5 s | 12         | 26,765       | 2,393         | $0.0024 | 6        |
| stolen-laptop   | claude    | 10.9 s | 9          | 22,208       | 1,877         | $0.0018 | 5        |
| expense-payment | claude    | 9.1 s  | 7          | 20,214       | 1,132         | $0.0013 | 3        |
| working-abroad  | claude    | 11.0 s | 11         | 23,189       | 1,873         | $0.0018 | 6        |
| hardware-key    | claude    | 8.1 s  | 7          | 21,236       | 1,040         | $0.0013 | 3        |
| refunds         | claude    | 10.6 s | 10         | 22,766       | 1,749         | $0.0017 | 5        |
| learning-budget | openai    | 6.4 s  | 6          | 11,272       | 1,000         | $0.0016 | 3        |
| stolen-laptop   | openai    | 7.8 s  | 8          | 12,274       | 1,360         | $0.0019 | 5        |
| expense-payment | openai    | 7.0 s  | 9          | 13,961       | 1,188         | $0.0020 | 5        |
| working-abroad  | openai    | 7.9 s  | 11         | 15,650       | 1,464         | $0.0023 | 6        |
| hardware-key    | openai    | 5.9 s  | 7          | 13,321       | 886           | $0.0018 | 3        |
| refunds         | openai    | 6.5 s  | 9          | 12,043       | 1,084         | $0.0017 | 5        |

Every run wrote a report that names the documents it read, with 3 to 6 findings.

| Framework         | Time a run | Tool calls a run | Input tokens a run | Of them cached | Output tokens a run | Cost a run | Findings |
| ----------------- | ---------- | ---------------- | ------------------ | -------------- | ------------------- | ---------- | -------- |
| LangGraph.js      | 13.6 s     | 10.7             | 22,234             | 0              | 2,477               | $0.0035    | 28       |
| Claude Agent SDK  | 10.4 s     | 9.3              | 22,730             | 16,704         | 1,677               | $0.0017    | 28       |
| OpenAI Agents SDK | 6.9 s      | 8.3              | 13,087             | 0              | 1,164               | $0.0019    | 27       |

## What the numbers say

- **Runs vary more than frameworks.** The model decides how much to read, so one
  framework's runs spread as far as the gaps between frameworks: the Claude Agent SDK
  took 8.1 to 12.5 s and 7 to 12 tool calls. Six runs a framework rank them; they don't
  measure them.
- **Tokens tell the frameworks apart where dollars don't.** The Claude Agent SDK carries
  Claude Code's own context into every turn, so 73% of its input, about 16,700 tokens a
  run, is read from the prompt cache at a tenth of the price. It moves as many input
  tokens as LangGraph, and costs half as much.
- **The OpenAI agents send the fewest tokens**, about 13,000 a run against 22,000 for
  the other two, and finish fastest; the Writer starts with only write_report.
- **LangGraph costs the most** because it caches nothing and spends a call on its plan.
  At $0.0035 a run, that is still a third of a cent.

## What each framework made easier and harder

**LangGraph.js**

- Easier: a run checkpoints every node, in the Postgres the app already has
  (`PostgresSaver`), so a killed run resumes from its last node with `--thread`. The
  graph can be drawn, and tested node by node with a scripted model.
- Harder: a state field can't share a node's name, and a conversation must end on the
  user's turn, because Haiku 5.5 refuses a prefill. Every state field needs a reducer, so
  a resumed run keeps its counts. Nothing is cached unless we add it.

**Claude Agent SDK**

- Easier: hooks (`PreToolUse` counted every call), permissions and in-process MCP tools
  work as in Claude Code, and the cache comes for free, which makes it the cheapest run.
- Harder: it runs Claude Code as a child process, so a research agent has to switch
  everything else off (`tools: []`, `strictMcpConfig`, `settingSources: []`, an
  environment with only the key) and check which account it bills. Its `num_turns`
  doesn't count model calls, so the run counts them itself.

**OpenAI Agents SDK**

- Easier: handoffs and guardrails are built in. The remit guardrail turns a question
  away before any model call, and a Researcher hands off to a Writer in one line.
- Harder: Anthropic models run through the AI SDK adapter, which is beta. Tracing is off,
  because its exporter needs an OpenAI key. The first comparison lost 4 runs out of 6:
  Anthropic refused the Researcher's signed thinking blocks in the Writer's call, until a
  handoff filter dropped them. A tool's unknown arguments were dropped quietly until its
  schema ran strict.

## What WorkBot uses

- **The product keeps its own loop** ([D10](../brain/architecture/decisions.md#d10-our-own-agent-loop-with-budgets)):
  it already enforces steps, dollars and time, and none of the three frameworks would
  remove code from it.
- **The Claude Agent SDK stays on the explainer**, where parity with Claude Code's hooks
  and permissions matters.
- **LangGraph.js is the framework for the first agent that must pause for a person and
  resume**, for 2 reasons:
  1. Its checkpoints live in the Postgres the app already has: no new service.
  2. Its graph can be drawn and tested with a scripted model, so every path of a long
     run is checked without a paid call.
- **The OpenAI Agents SDK is a pattern to copy, not a dependency.** WorkBot runs
  Anthropic models, and the adapter for them is beta. Its handoff and guardrail shapes
  are worth copying; `@openai/agents` stays only for this comparison.

To run the comparison again: `pnpm frameworks` (it spends ANTHROPIC_API_KEY credit, about
$0.04 for the 18 runs: see `docs/commands.md`). It saves every run's report to
`.data/frameworks/`.
