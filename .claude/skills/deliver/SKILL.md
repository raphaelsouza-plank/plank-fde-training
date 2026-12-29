---
name: deliver
description: Delivers a WorkBotSquad issue's finished branch as a reviewed PR. Runs the full test gate and checks every acceptance criterion and invariant; only if all pass, opens the PR with the Linear link, watches CI, then runs one round of /pr-review, fixing defensible critical and high findings and clear medium wins (asking before any design change) and running /simplify after the fixes, then a security and pen test and a live usage test in parallel against the production build, and ends with a bottom-line-first PR description. Logs each step as a PR comment. Never implements or merges. Use after /implement, or when the user runs /deliver <WB-N> [--base <branch>].
argument-hint: <WB-N> [--base <branch>]
---

# Deliver an issue

Arguments: `$ARGUMENTS` — the issue id (`WB-N`), then optionally `--base <branch>`: the
branch this one was stacked on by `/setup --base`, which the PR targets and every diff
starts from. Without it the base is `main`. Below, `<base>` is that branch.

Linear: team **WorkBotSquad** (key `WB`). Ticket ids go in commit subjects only, as `(WB-N)`
at the end, never in code, docs or branch names.

This skill tests, opens the PR, watches CI, runs the review loop and the final checks, and
fixes what they find within the design. It **never** calls /implement, /api-route,
/component or any other skill that builds the feature, and it never merges. When the
gate, the criteria or CI fail before the PR is reviewed, it reports and stops, so the
skill that chains the workflow can go back and fix.

**Major decisions: ask first.** Before any major or critical decision, stop, report it to
the user and ask, before development continues. For example: changing the data model, an
API contract or the acceptance criteria; adding a dependency, service, or authentication;
deleting data or files; rewriting history or force-pushing; anything hard to undo.

**Live API calls: none of its own.** A call that uses a real API key (`pnpm try:anthropic`,
or any request to Anthropic or another paid API) spends the key owner's credit, and
/implement already made the one a criterion needs. Reuse its output as the evidence. If
there is none in the conversation, ask the user before making the call, and make it at
most once. Never call live to check a fix, debug or retry.

**Always ask before a live call.** Even when a criterion needs it, stop and ask the user
first, stating what the call will do (the command, the model, the prompt, how many calls)
and its estimated cost: input tokens × the model's input price plus output tokens × its
output price (prices per million tokens in `ANTHROPIC_MODELS`, `src/lib/providers.ts`),
both the expected cost and the worst case at the call's max tokens. A call through the
Claude CLI (`claude -p`, the `claude` provider) runs on the user's own subscription: ask
the same way, giving "subscription usage" in place of a dollar estimate. Make the call
only after a yes; on a no, mark the criterion PENDING with the reason.

**Bottom line up front.** The PR description and every PR comment open with the outcome
in one or two sentences (what changed, or what the step found and did), then the
detail. No preamble.

**Log each step on the PR.** The simplify cuts, the review and the final checks
each get one PR comment (`gh pr comment <n> --body-file <file>`, the file in the
session's scratchpad), written bottom line first. The chat gets a one-line summary of
each.

**Severities.** /pr-review reports critical, high, medium and low; in the runbook's terms
critical and high are P0/P1, medium is P2.

**Fixing a finding.** Judge each finding against the code before acting; a reviewer can be
wrong. Fix, without asking, a critical or high finding that holds up and a medium one whose
fix is small, clear and safe, when the fix keeps the feature's logic and design: validate
an input with Zod, escape output, add `Cache-Control: no-store`, stop logging a secret,
handle a missing value. **Ask first, and change nothing,** when a fix would change the
design or behaviour: authentication or a login, a new dependency or service, a different
data model or API contract, behaviour the criteria did not ask for. Leave low findings,
and medium ones that aren't clear wins, as they are, with the reason. Every finding gets a
disposition: fixed (with the commit), won't fix (why), asked (the question), or dropped
(why it is wrong). After any fix: run the four-step gate from step 2, commit as
`Fix <what> (WB-N)` and push; if a fix breaks the gate, revert it and record it as not
fixed. If a fix changes what the feature does for its users, run `/explainlikeiam5 WB-N`
with the Skill tool to update its entry in `docs/explain-like-five.md`, and commit the
entry with the fix. If the user approves a change to the acceptance criteria or
invariants, update them in the Linear issue and in the ticket's entry under `## Done`
in `docs/backlog.md`, and commit that with the fix.

## Steps

1. **Find the issue and its branch.**
   - The issue id is the argument. Without one, take it from the newest commit subject
     ending in `(WB-N)` in `git log origin/<base>..HEAD`; if there is none, stop and ask.
   - Stop if the current branch is `main` or `<base>`, if the working tree has
     uncommitted changes, or if the branch has no commits ahead of `origin/<base>`.
   - Read the issue with `get_issue`: its title, URL, numbered acceptance criteria and
     invariants (an older issue may have none).

2. **Test the feature.** Run `pnpm check`, then `pnpm test:unit`, then `pnpm build`, then
   `pnpm test:e2e`, each only after the one before passes. If a step fails, report which
   one and its failing output, then stop: no PR, no fixes.

3. **Check every acceptance criterion and invariant.** For each criterion, find the
   evidence: the test(s) that check it, by name (search the tests the branch added or
   changed), or a check you run against the production build (`pnpm start` on a free
   port, a curl, then stop the server by its port's process). For a criterion that needs
   a live API call, the evidence is the output /implement recorded (see above), not a new
   call. Make a table:

   | Criterion | Evidence | Result |
   | --------- | -------- | ------ |

   A criterion nothing checks is FAIL. A criterion the issue marks "(Tested manually.)"
   is MANUAL, not FAIL: give the closest evidence and leave it out of the count. Then a
   second table for the invariants, each with the test that tries to break it; an
   invariant with no such test is FAIL. If any criterion or invariant fails, report the
   tables and stop: no PR.

4. **Open the PR.** Push the branch (`git push -u origin <branch>`). If the branch
   already has an open PR, reuse it; otherwise `gh pr create --base <base>` with the title
   `<issue title> (WB-N)` and a first body: `Linear: <issue URL>`, with a stacked PR
   `Stacked on #<n> (<base>): merge that first.` (its PR number from `gh pr list --head
   <base>`), a sentence on what changed, and the closing line `🤖 Generated with [Claude Code](https://claude.com/claude-code)`
   (step 9 writes the full description). Add the PR to the Linear issue: `save_issue`
   with `links` `[{ url: <PR URL>, title: "PR #<n>" }]`.

   Post the first PR comment: what /implement's `/simplify` pass cut, from its report in
   this conversation (or "No /simplify report in this session" when there is none).

5. **Watch CI.** `gh pr checks <n> --watch --fail-fast`, with a long timeout; run it
   again while checks are still pending. If a check fails, report it with the end of
   `gh run view <run id> --log-failed`, then stop. If the PR has no checks, say so and go
   on. Watch CI again the same way after every later push.

6. **Review: one round.** Run `/pr-review <n>` once, with the Skill tool, passing the
   issue's invariants so the reviewers check them. Its dialog asks the user which
   findings to fix, and it fixes and commits the ones chosen; push them. Give every
   finding its disposition: fixed (the commit), won't fix (not chosen: the user's
   call), or dropped (why it is wrong). Don't run the review again after the fixes: the final checks (step 7) test
   the fixed code. After the fixes, run `/simplify` with the Skill tool on the branch's
   changes to fold the round's patches back into the fewest concepts, run the gate,
   commit as `Simplify <what> (WB-N)` and push (skip it when nothing was fixed). Post the
   round's PR comment: the verdict, then each finding with its severity, `file:line` and
   disposition, and the simplify cuts. The review is CLEAN when every critical and
   high finding that holds up is fixed, and ESCALATED when one is left standing (the user
   declined its fix, or it can't be fixed within the design): then report it and stop.
   A NEEDS A PERSON verdict counts as REQUEST CHANGES: a finding for a person is a
   question for the user, so ask it, and it stands until they answer.
   Then watch CI (step 5).

7. **Final checks, in parallel on the final commit.** Start the production build once for
   both: `pnpm start --port <free port>` with `DATABASE_URL=memory://`, and
   `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY`, `BRAVE_SEARCH_API_KEY` and
   `CLAUDE_CODE_OAUTH_TOKEN` set to empty strings, so no check can spend a key's credit (if
   the server won't start that way, report it and ask). Then, in one message, launch two
   `general-purpose` subagents with `model: sonnet`. Brief each with the PR title, the
   diff command (`git diff origin/<base>...HEAD`), the criteria and invariants, the server's
   address and key, and these rules: change no file in the repo; write scripts and
   output only in the session's scratchpad; commit nothing; make no paid API call and
   reach no host outside 127.0.0.1 and localhost; set every key a script could spend
   (`ANTHROPIC_API_KEY` and the rest) on its own command line, empty or fake, never
   through an unquoted shell variable; run every script that loads app code with
   `DATABASE_URL=memory://`, so nothing it writes (a model call writes a trace row)
   lands in `.data/pg` or the developer's Postgres, and end it with `process.exit()`,
   since an open database connection keeps Node running after its last line; report
   each problem with its severity,
   the request or steps that show it and what came back, or `No findings.`
   - **Security and pen test:** audit the diff for injection, auth and authorization
     gaps, leaked data or secrets, SSRF, and ways around a boundary or an invariant, then
     try each likely attack against the running server, the independent ones in
     parallel.
   - **Live usage test:** use the changed pages and routes as a user would, in headless
     Chrome through `playwright-core` (as `src/lib/browser-agent.ts` launches it),
     covering each criterion's path, its error states and the invariants. When the diff
     changes a page, save a 1024×768 screenshot of each changed page in the scratchpad.

   Once both report, stop the server by its process id. Judge their findings as in
   "Fixing a finding"; each real problem fixed also gets a committed unit or e2e test that
   fails without the fix (the ad-hoc scripts stay out of git). After fixes, watch CI and
   re-run once only the check that found them. Post the PR comment: the outcome, then
   each check's findings and dispositions. Problems still standing after the re-run make
   the final checks FAIL.

8. **Screenshots.** When there are screenshots, attach them to the Linear issue
   (`prepare_attachment_upload`, then `create_attachment_from_upload`), never to git.

9. **Write the PR description,** bottom line first, with `gh pr edit <n> --body-file`:
   - `Linear: <issue URL>`
   - **What changed:** one or two sentences, then the main changes as short bullets.
   - **Invariants:** each one and the test that enforces it.
   - **How it was tested:** the gate, the criteria as a ticked checklist with their
     evidence (a manual criterion stays unticked, marked "Tested manually by the
     user"), the review and the final checks, with links to their PR comments.
   - **Screenshots:** "On the Linear issue" when step 8 attached any.
   - the closing line `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

10. **Report** the test results, the criteria and invariants tables, the PR link, the CI
    result, the review, the final checks, and the findings fixed, waiting for an
    answer, and left. End with exactly one line in this form, for skills that chain
    after this one:

    `DELIVER: WB-N | PR #<n> <URL, or none> | tests PASS/FAIL | criteria <passed>/<total>, <m> manual | CI PASS/FAIL/none | review CLEAN/ESCALATED/none | final checks PASS/FAIL/none | findings fixed <f>, pending <p>`

    `<total>` counts every criterion except the manual ones, plus every invariant.
    Review is `none`, and final checks `none`, when the skill stopped before them.
