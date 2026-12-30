---
name: implement
description: Implements a WorkBotSquad Linear issue on its branch, from its acceptance criteria, invariants and the task description, using /api-route and /component where they fit; writes the tests, runs the full gate, runs /simplify to cut the change to its fewest concepts, moves the ticket to Done in docs/backlog.md beside its explain entry, commits with the ticket id, and ends by grading every acceptance criterion and invariant with evidence. Use after /issue and /setup, or when the user runs /implement <WB-N> [task description].
argument-hint: <WB-N> [task description]
---

# Implement an issue

Arguments: `$ARGUMENTS` — the issue id (`WB-N`), then the task description given to /issue.
A `--base <branch>` among them names the branch this one is stacked on (`/setup --base`):
every `origin/main` below is then `origin/<base>`, so the diff holds only this ticket.

Linear: team **WorkBotSquad** (key `WB`). Ticket ids go in commit subjects only, as `(WB-N)`
at the end, never in code, docs or branch names.

**Major decisions: ask first.** Before any major or critical decision, stop, report it to
the user and ask, before development continues. For example: changing the data model, an
API contract or the acceptance criteria; adding a dependency, service, or authentication;
deleting data or files; rewriting history or force-pushing; anything hard to undo.

**Live API calls: as few as possible, ideally one.** A call that uses a real API key
(`pnpm try:anthropic`, or any request to Anthropic or another paid API) spends the key
owner's credit. Tests never make one (step 7). Make one only for a criterion that can't be
checked otherwise, in step 12, at most once per task, with the smallest prompt. Never call
live to debug, explore or retry; if the call fails, report the error as the evidence and
stop calling. If a `Fix:` section carries the output of an earlier live call and the code
on that call's path hasn't changed, reuse that output instead of calling again; if it has
changed, or the call failed, ask the user before calling again.

**Always ask before a live call.** Even when a criterion needs it, stop and ask the user
first, stating what the call will do (the command, the model, the prompt, how many calls)
and its estimated cost: input tokens × the model's input price plus output tokens × its
output price (prices per million tokens in `ANTHROPIC_MODELS`, `src/lib/providers.ts`),
both the expected cost and the worst case at the call's max tokens. A call through the
Claude CLI (`claude -p`, the `claude` provider) runs on the user's own subscription: ask
the same way, giving "subscription usage" in place of a dollar estimate. Make the call
only after a yes; on a no, mark the criterion PENDING with the reason.

## Principles

They apply to the code this ticket adds or changes; existing behaviour stays unless the
ticket changes it.

- **Minimal.** KISS and DRY: the fewest concepts, abstractions and lines that meet the
  criteria. No speculative scaffolding: no option, flag, layer or file for a case the
  ticket doesn't have.
- **Typed at the edges.** Where input has structure, parse it into a strict type (a Zod
  schema, a discriminated union, an enum) so an invalid state fails at parse or compile
  time instead of deep inside the code.
- **Guardrails at every boundary.** Each invariant is enforced where data enters: a
  route, a form, a Server Action, a model's reply, a database row.
- **Fail loudly.** Reject malformed input with a clear error; never guess, patch it up
  or quietly drop it.
- **Bottom line up front.** Code comments and the report open with the point (what and
  why), then the detail.

## Steps

1. **Find the issue and its branch.**
   - The issue id is the first argument. Without one, take it from the newest commit
     subject ending in `(WB-N)` in `git log origin/main..HEAD`; if there is none, stop
     and ask.
   - If the current branch is `main`, stop: run /setup first, which creates the branch.
   - If the working tree has uncommitted changes, stop and ask.
   - Read the issue with `get_issue`: its title, numbered acceptance criteria and
     invariants (an older issue may have none). The rest
     of the arguments is the task description; if it is missing, work from the criteria
     and say so in the report.
   - If the arguments include a `Fix:` section (a failure report from /deliver, passed by
     /development-loop), fixing those failures comes first: the failing gate step, the
     failed criteria, the failed CI check. The rest of the steps still apply.

2. **Mark it started.** `save_issue` with the issue id and `state` In Progress.

3. **Read before writing.** `AGENTS.md`; the folder guide of any folder you will touch
   (`src/app/api/AGENTS.md`, `content/knowledge/AGENTS.md`); the relevant guide in
   `node_modules/next/dist/docs/` for any Next.js API you use (this Next.js version
   differs from older ones); and the nearest existing code of the same kind.

4. **Map the criteria and invariants.** For each criterion, write the change that meets
   it: the file, function, route or page. For each invariant, write the boundary that
   enforces it. Print the mapping. Ask only if a criterion or an invariant is ambiguous or
   contradicts the description; otherwise go on without waiting, so the skill can chain.

5. **Use the specialised skills where they fit,** with the Skill tool:
   - a new API route under `src/app/api/` → `/api-route <name> [methods]`
   - a new shared UI component in `src/components/` → `/component <Name>`

   Tell them they are called from /implement: they stay on this branch and end every
   commit subject with `(WB-N)`. Keep the tests they write.

6. **Implement the rest** with the conventions in `AGENTS.md`: server components by
   default, `pageMetadata` on every page, settings only through `config`, shared logic in
   `src/lib`, thin route handlers, Zod for every input. Build what the criteria and the
   description ask for, nothing more.

7. **Write the tests** for everything the specialised skills did not cover:
   - unit tests next to the code as `*.test.ts(x)`, following
     `src/app/api/health/route.test.ts`, `src/components/site-header.test.tsx` and
     `src/lib/requests.test.ts` (which runs on the in-memory database)
   - an end-to-end test in `e2e/` when a criterion is about a page, a route or a flow on
     the production build (`e2e/submit-request.ts` submits the intake form)

   Every criterion a test can check gets at least one test that checks it, and every
   invariant a test that tries to break it (the malformed input, the missing key, the
   value one past the limit) and sees it rejected. Tests never
   reach a real API or need a real key: pass a fake `fetch`, as
   `src/lib/providers.test.ts` does.

8. **Run the gate,** each step only after the one before passes:
   `pnpm check`, then `pnpm test:unit`, then `pnpm build`, then `pnpm test:e2e`.
   On a failure, fix the code (or a test whose old behaviour the task changes on purpose)
   and run the gate again. Never commit while a step fails.

9. **Simplify.** Run `/simplify` with the Skill tool on the branch's changes
   (`git diff origin/main...HEAD` plus the working tree), so the change keeps only the
   types, modules, fields, flags and abstractions it needs: merged, inlined or deleted
   until nothing more can go. It must not change behaviour or break a criterion or an
   invariant. Run the gate (step 8) again; if it fails, revert the cut that broke it.
   Keep what it cut, in a few lines, for the report: /deliver posts it on the PR. On a
   `Fix:` round, skip this step.

10. **Explain it like I'm five.** Run `/explainlikeiam5 WB-N` with the Skill tool, after
    the gate passes. It writes the ticket's full entry in `docs/explain-like-five.md`
    (moving it out of "Not built yet"), in its own style and from the criteria and the
    code. Don't write the entry yourself. On a `Fix:` round, run it only if the fix
    changes what the feature does.

    Then **move the ticket to Done in the backlog,** in the same way and the same PR:
    in `docs/backlog.md`, move the ticket's whole entry (its heading, labels, criteria
    and invariants) from `## Todo` to the end of `## Done`, just before `## Todo`. Keep
    its text as `/setup` wrote it, except where the issue's criteria or invariants
    changed in Linear since: then copy them as they are now. If the entry is missing,
    add it under `## Done` in `/setup`'s format. On a `Fix:` round, skip this unless the
    issue's criteria or invariants changed.

11. **Commit** in small, clear commits, each subject ending with `(WB-N)`; the backlog
    move from step 10 goes with the explain entry, as
    `Explain <title> and move it to Done in the backlog (WB-N)`. This skill
    stops at local commits: do not run `git push`, `gh pr create` or anything else that
    publishes the branch.

12. **Evaluate the acceptance criteria and invariants.** Report a table with one row per
    criterion:

    | Criterion | Evidence | Result |
    | --------- | -------- | ------ |

    Evidence is the test(s) that check it, by name, or a command you ran and what it
    returned (for example a curl of the route on `pnpm build && pnpm start`). A criterion
    that needs a live API call gets that one call, made here and only here, after the user
    approves it (see "Always ask before a live call" above), and its exact output is the
    evidence. A criterion nothing checks is FAIL, never assumed to pass. A criterion
    the issue marks "(Tested manually.)" is MANUAL: the user's to check, neither
    passed nor failed. Give the closest evidence you have (a test or live run of the
    same path) and leave it out of the count. Then a second table, one row per
    invariant, with the test that tries to break it (an invariant with no such test is
    FAIL). Then list the gate results, what /simplify cut and the commits, and end with
    exactly one line in this form, for skills that chain after this one:

    `IMPLEMENT: WB-N | <branch> | <passed>/<total> criteria passed, <m> manual`

    `<total>` counts every criterion except the manual ones, plus every invariant.
