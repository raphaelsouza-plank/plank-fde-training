---
name: deliver
description: Delivers a WorkBotSquad issue's finished branch as a reviewed PR. Runs the full test gate and checks every acceptance criterion; only if all pass, opens the PR with the Linear link and a description, watches CI, runs /pr-review, fixes critical and high findings that keep the design, and asks before anything else. Never implements or loops; on a failure it reports. Use after /implement, or when the user runs /deliver <WB-N>.
argument-hint: <WB-N>
---

# Deliver an issue

Arguments: `$ARGUMENTS` — the issue id (`WB-N`).

Linear: team **WorkBotSquad** (key `WB`). Ticket ids go in commit subjects only, as `(WB-N)`
at the end, never in code, docs or branch names.

This skill tests, opens the PR, watches CI and acts on the review. It **never** calls
/implement, /api-route, /component or any other skill that builds the feature, and it
never merges. When tests, criteria or CI fail, it reports and stops, so the skill that
chains the workflow can go back and fix.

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

## Steps

1. **Find the issue and its branch.**
   - The issue id is the argument. Without one, take it from the newest commit subject
     ending in `(WB-N)` in `git log origin/main..HEAD`; if there is none, stop and ask.
   - Stop if the current branch is `main`, if the working tree has uncommitted changes,
     or if the branch has no commits ahead of `origin/main`.
   - Read the issue with `get_issue`: its title, URL and numbered acceptance criteria.

2. **Test the feature.** Run `pnpm check`, then `pnpm test:unit`, then `pnpm build`, then
   `pnpm test:e2e`, each only after the one before passes. If a step fails, report which
   one and its failing output, then stop: no PR, no fixes.

3. **Check every acceptance criterion.** For each, find the evidence: the test(s) that
   check it, by name (search the tests the branch added or changed), or a check you run
   against the production build (`pnpm start` on a free port, a curl, then stop the
   server by its port's process). For a criterion that needs a live API call, the
   evidence is the output /implement recorded (see above), not a new call. Make a table:

   | Criterion | Evidence | Result |
   | --------- | -------- | ------ |

   A criterion nothing checks is FAIL. If any criterion fails, report the table and
   stop: no PR. A criterion the issue marks "(Tested manually.)" is MANUAL, not FAIL:
   give the closest evidence and leave it out of the count.

4. **Open the PR.** Push the branch (`git push -u origin <branch>`). If the branch
   already has an open PR, update its body; otherwise `gh pr create --base main` with:
   - title: `<issue title> (WB-N)`
   - body: `Linear: <issue URL>`, a short description of what changed (from the commits
     and the diff), the acceptance criteria as a ticked checklist with their evidence
     (a manual criterion stays unticked, marked "Tested manually by the user"),
     and the closing line `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

   Then add the PR to the Linear issue: `save_issue` with `links`
   `[{ url: <PR URL>, title: "PR #<n>" }]`.

5. **Watch CI.** `gh pr checks <n> --watch --fail-fast`, with a long timeout; run it
   again while checks are still pending. If a check fails, report it with the end of
   `gh run view <run id> --log-failed`, then stop. If the PR has no checks, say so and go
   on.

6. **Review.** Run `/pr-review <n>` with the Skill tool and keep its findings.

7. **Act on the findings.**
   - **Critical and high: fix right away when the fix keeps the feature's logic and
     implementation as they are.** For example: validate an input with Zod, escape
     output, add `Cache-Control: no-store`, stop logging a secret, handle a missing
     value. **Ask first, and change nothing,** when the fix would change the design or
     behaviour: adding authentication or a login, a new dependency or service, a
     different data model or API contract, or behaviour the criteria did not ask for.
   - **Medium and low: ask first.** List them and ask which to apply; change only what
     the user approves.
   - If a fix changes what the feature does for its users, run `/explainlikeiam5 WB-N`
     with the Skill tool to update its entry in `docs/explain-like-five.md`, and commit
     the entry with the fix.
   - After any fix: run the four-step gate from step 2 again, commit as
     `Fix <what> (WB-N)`, push, and watch CI again (step 5). If a fix breaks the gate,
     revert it and report it. Do not run the review again: looping is the chaining
     skill's job.

8. **Report** the test results, the criteria table, the PR link, the CI result, and the
   findings fixed, waiting for an answer, and left. End with exactly one line in this
   form, for skills that chain after this one:

   `DELIVER: WB-N | PR #<n> <URL, or none> | tests PASS/FAIL | criteria <passed>/<total>, <m> manual | CI PASS/FAIL/none | findings fixed <f>, pending <p>`

   `<total>` counts every criterion except the manual ones.
