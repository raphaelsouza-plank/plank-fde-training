---
name: development-loop
description: Runs a WorkBot task end to end from a description. Chains /setup (Linear issue and branch), /implement (feature and tests) and /deliver (gate, acceptance criteria, PR, CI, /pr-review), going back to /implement whenever /deliver reports a failure, until the PR is open with CI passing after the review. Use when the user runs /development-loop <task description> or asks to take a task from description to reviewed PR.
argument-hint: <task description>
---

# Development loop

Task description: `$ARGUMENTS`

This skill only orchestrates. The work happens in /setup, /implement and /deliver, run with
the Skill tool. Each ends with a one-line summary (`SETUP:`, `IMPLEMENT:`, `DELIVER:`);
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

1. **Set up.** If the description is empty, ask for one and stop. Run
   `/setup <description>`. It shows the drafted issue and waits for the user's approval.
   From its `SETUP: WB-N | <url> | <branch>` line, keep the issue id, URL and branch. If
   it stopped without that line (declined, duplicate, error), stop and report why.

2. **Implement.** Run `/implement WB-N <description>`. Read its
   `IMPLEMENT: WB-N | <branch> | <passed>/<total> criteria passed` line.

3. **Deliver.** Run `/deliver WB-N`. Read its `DELIVER:` line.

4. **Loop back on a failure.** If the `DELIVER:` line reports tests FAIL, fewer criteria
   passed than the total, or CI FAIL:
   - run `/implement WB-N <description>` again, adding deliver's failure report (the
     failing step and its output, the criteria table, the failed CI check and its log)
     under `Fix:`, so it fixes those first, plus the output of the live call, if one was
     made, so it is reused instead of made again
   - then run `/deliver WB-N` again; it reuses the same PR

   That is one round. Allow at most **3** rounds of implement and deliver. If it still
   fails after the third, stop and report the last failure to the user.

5. **Finish** when the `DELIVER:` line shows tests PASS, all criteria passed and CI PASS,
   and the review has been handled: critical and high findings fixed, and every
   question /deliver asked answered by the user (with any approved changes delivered).
   Report the issue link, the branch, the PR link, how many rounds it took, the criteria
   table and what the review found and what was done about it. End with exactly one line:

   `DEVELOPMENT-LOOP: WB-N | PR #<n> <URL> | <rounds> round(s) | DONE`

   or, when it stopped early, `… | STOPPED: <why>`.
