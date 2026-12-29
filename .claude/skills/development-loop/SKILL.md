---
name: development-loop
description: Runs a WorkBot task end to end from a description. Chains /issue (Linear issue with criteria and invariants, locked with the user), /setup (branch and backlog), /implement (feature, tests, /simplify) and /deliver (gate, criteria, PR, CI, one /pr-review round, security and pen test, live usage test, PR description), going back to /implement whenever /deliver reports a failure, until the PR is open with CI passing after the review and the final checks. Use when the user runs /development-loop [--base <branch>] <task description> or asks to take a task from description to reviewed PR.
argument-hint: "[--base <branch>] <task description>"
---

# Development loop

Task description: `$ARGUMENTS`

**Stacking: `--base <branch>`.** When the arguments start with `--base <branch>`, the
ticket is built on that branch instead of main, so a sequence of tickets can each build
on the last one's unmerged branch, every PR showing only its own diff. Take it out of the
description, and pass the same `--base <branch>` to /setup, /implement and /deliver
below. Without it, everything starts from main, as before.

This skill only orchestrates. The work happens in /issue, /setup, /implement and /deliver,
run with the Skill tool. Each ends with a one-line summary (`ISSUE:`, `SETUP:`,
`IMPLEMENT:`, `DELIVER:`);
read it to decide what comes next. It never merges the PR.

**Major decisions: ask first.** Before any major or critical decision, stop, report it to
the user and ask, before development continues. For example: changing the data model, an
API contract or the acceptance criteria; adding a dependency, service, or authentication;
deleting data or files; rewriting history or force-pushing; anything hard to undo. When a
skill below stops to ask, wait for the user's answer before going on.

**Live API calls: as few as possible, ideally one per task.** A call that uses a real API
key (`pnpm try:anthropic`, or any request to Anthropic or another paid API) spends the key
owner's credit. Only a criterion that needs a live call justifies one; /implement makes it
once and its output is the evidence for the rest of the loop. /deliver and later rounds
reuse that output and never call again on their own. If a round changes code on that
call's path, or the call failed, ask the user before calling again. Never retry a failed
live call to make a round pass: report it. Every live call, including the first, waits for
the user's yes to a question that states what it will do and its estimated cost (expected
and worst case, from the prices in `ANTHROPIC_MODELS`, or "subscription usage" for a
Claude CLI call on the user's own subscription); wait for that answer before going on.

## Steps

1. **Create the issue.** If the description is empty, ask for one and stop. Run
   `/issue <description>`. It shows the drafted issue and waits for the user's approval.
   From its `ISSUE: WB-N | <url> | <title>` line, keep the issue id and URL, and keep
   every decision the user made while approving it. If it stopped without that line
   (declined, duplicate, error), stop and report why.

2. **Set up.** Run `/setup WB-N` (with `--base <branch>` when given). From its `SETUP: WB-N | <url> | <branch>` line, keep the
   branch. If it stopped without that line, stop and report why.

3. **Implement.** Run `/implement WB-N <description>` (with `--base <branch>` when given), adding the user's decisions from
   step 1. Read its line:
   `IMPLEMENT: WB-N | <branch> | <passed>/<total> criteria passed, <m> manual`.

4. **Deliver.** Run `/deliver WB-N` (with `--base <branch>` when given). Read its `DELIVER:` line. If it reports the review
   ESCALATED (a critical or high finding left standing after its one review round), stop and
   report them to the user; don't loop back.

5. **Loop back on a failure.** If the `DELIVER:` line reports tests FAIL, fewer criteria
   passed than the total (manual criteria aren't counted, and never loop), CI FAIL or
   final checks FAIL:
   - run `/implement WB-N <description>` again (with the same `--base`), adding deliver's failure report (the
     failing step and its output, the criteria and invariants tables, the failed CI
     check and its log, the final-check findings still standing)
     under `Fix:`, so it fixes those first, plus the output of the live call, if one was
     made, so it is reused instead of made again
   - then run `/deliver WB-N` again, with the same `--base`; it reuses the same PR

   That is one round. Allow at most **3** rounds of implement and deliver. If it still
   fails after the third, stop and report the last failure to the user.

6. **Finish** when the `DELIVER:` line shows tests PASS, all counted criteria passed, CI
   PASS, the review CLEAN and the final checks PASS, and every question /deliver asked
   has been answered by the user (with any approved changes delivered). Report the issue
   link, the branch, the PR link, how many rounds it took, the criteria and invariants
   tables (with the manual criteria the user still has to check), and what the review
   and the final checks found and what was done about it, bottom line first. End with exactly one line:

   `DEVELOPMENT-LOOP: WB-N | PR #<n> <URL> | <rounds> round(s) | DONE`

   or, when it stopped early, `… | STOPPED: <why>`.
