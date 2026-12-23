# Eval tasks

2 tasks for the fleet, numbered after the 50 in `docs/fleet-tasks.md`, in the same shape:
each a closed brief with its Goal, Acceptance criteria, Constraints, Related code and docs,
and the Test to write first, and no file changed by both.

`node scripts/fleet.mjs file docs/eval-tasks.md` files them, and
`node scripts/fleet.mjs run --local 2 --cloud 0 --batch 2` works them. Record the
baseline on main first, both subsets, since the gate compares a run with the last one of
the same task and subset: `DATABASE_URL=memory:// pnpm eval --task all --record`, then
`DATABASE_URL=memory:// pnpm eval --task all --smoke --record`. Let nothing else append
to the scoreboard until the fleet ends: two branches that append to
`content/eval/scoreboard.jsonl` conflict at merge.

No agent runs an eval: its worktree holds no key. A task that needs a measurement says
which command the maintainer, the repository's owner, runs.

Line numbers are those of the commit that added this file.

## F-51 Run the eval gate on pull requests

### Goal

A workflow, `.github/workflows/eval.yml`, runs the eval gate on the smoke subset on every pull request that changes a prompt, a tool, a model, a knowledge document or an eval, and posts its report as one comment that each later run updates. Run by hand (workflow_dispatch) on main, it runs the full suite, records it on the scoreboard and commits the scoreboard to main.

### Acceptance criteria

1. `on.pull_request.paths` lists the prompt (`src/lib/system-prompt.ts`, `src/lib/prompts.ts`, `src/lib/chat.ts`), the tools (`src/lib/tools.ts`, `src/lib/tool.ts`, `src/lib/knowledge-tools.ts`), the models (`src/lib/routing.ts`, `src/lib/providers.ts`), the knowledge (`content/knowledge/**`) and the evals (`src/lib/eval*.ts`, `cli/eval.ts`, `content/eval/*.json`, `content/expected/**`), and nothing else triggers it. `on.workflow_dispatch` runs the full suite.
2. The pull request job sets up as `.github/workflows/check.yml` does, then runs `pnpm eval --smoke --gate --report eval-report.md` with `ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}` and `DATABASE_URL: memory://` on that step only. A step with `if: always()` posts `eval-report.md` as a comment, or edits the comment that already starts with `<!-- workbot-eval-report -->` (the report's first line), so a pull request has one; the job fails when the gate does.
3. The pull request job runs only for a pull request from this repository (`github.event.pull_request.head.repo.full_name == github.repository`), with `permissions: contents: read, pull-requests: write`. There is no `pull_request_target` trigger.
4. The workflow_dispatch job runs only on `refs/heads/main`, with `permissions: contents: write`: `pnpm eval --task all --record` with the same two env values, then commits `content/eval/scoreboard.jsonl` alone as `github-actions[bot]` and pushes it to main.

### Constraints

- Changes only: `.github/workflows/eval.yml`, `scripts/eval-workflow.test.ts`.
- `.github/` is guarded: the queue sends this pull request to a person before any review.
- The repository secret ANTHROPIC_API_KEY is the only credential the workflow reads, besides the job's own GITHUB_TOKEN; never print it or pass it to a step that doesn't run the eval.
- Never run `pnpm eval` or any command that calls a paid API: the worktree holds no key. The maintainer checks the first gated pull request.
- No new dependency; don't edit AGENTS.md, docs/backlog.md or docs/explain-like-five.md.

### Related code and docs

- `.github/workflows/check.yml:18-26`: checkout, pnpm, Node 26 and the frozen install to copy.
- `cli/eval.ts:1-20`: what `--smoke`, `--gate`, `--record` and `--report <file>` do and the exit codes.
- `src/lib/eval-gate.ts:21-27`: `SCOREBOARD_FILE` and `REPORT_MARKER`.
- `docs/commands.md`, the `pnpm eval` entry: what a run costs.

### Test

Write first: `scripts/eval-workflow.test.ts`, which parses `.github/workflows/eval.yml` with `yaml` and asserts the triggers (the pull request paths of criterion 1, workflow_dispatch, no pull_request_target), that the only secret it names is ANTHROPIC_API_KEY, that the pull request job runs `pnpm eval --smoke --gate --report eval-report.md` with `DATABASE_URL: memory://`, skips a fork's pull request and finds its comment by the marker in an `if: always()` step, and that the workflow_dispatch job runs on main only and commits `content/eval/scoreboard.jsonl` alone.

## F-52 Name a source by its path in the system prompt

### Goal

WorkBot's system prompt asks it to name the document it answered from by its path in the knowledge base, such as `policies/travel`, so an answer's source is one a reader can open and an eval can check, never a title that two documents could share.

### Acceptance criteria

1. The Sources paragraph (`SOURCES` in `src/lib/system-prompt.ts`) says to name the document used by its path, with the example `policies/travel`, in place of "name the document you used".
2. The prompt keeps its four paragraphs in order (identity, sources, safety, style), the rest of their text, and stays under 200 words.
3. `src/lib/system-prompt.test.ts` asserts the path instruction and its example, and still passes every other test.
4. Under Plan, the pull request names the measurement for the maintainer: `DATABASE_URL=memory:// pnpm eval --task all --record` and `DATABASE_URL=memory:// pnpm eval --task all --smoke --record` on main before the merge and again after it, so the scoreboard holds the before and after of both subsets.

### Constraints

- Changes only: `src/lib/system-prompt.ts`, `src/lib/system-prompt.test.ts`.
- Never run `pnpm eval` or any command that calls a paid API: the worktree holds no key.
- Don't edit the eval cases (`content/eval/golden.json`): if a case contradicts the new instruction, say so under Plan for the maintainer.
- No new dependency; don't edit AGENTS.md, docs/backlog.md or docs/explain-like-five.md.

### Related code and docs

- `src/lib/system-prompt.ts:13`: `SOURCES`, "name the document you used".
- `src/lib/system-prompt.test.ts:14-27`: the test of the four paragraphs.
- `content/knowledge/policies/travel.md`: the example's document, at the path `policies/travel`.
- `content/eval/golden.json`: the answer cases' criteria "Names the Travel policy or the hotel FAQ as its source."

### Test

Write first: `src/lib/system-prompt.test.ts`, a test that asserts the Sources paragraph says to name the document by its path and gives `policies/travel` as the example, and no longer says only "name the document you used".
