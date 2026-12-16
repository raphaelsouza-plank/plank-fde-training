---
name: pr-review
description: Reviews a WorkBot pull request, or the current branch when no PR number is given, by running the bug-hunter, performance-reviewer and security-reviewer subagents in parallel, then writes one review with the findings grouped by severity, duplicates merged, and a verdict. Use when the user asks for a PR or code review, or runs /pr-review [pr-number].
argument-hint: "[pr-number]"
---

# Review a pull request

Arguments: `$ARGUMENTS`: a PR number, optionally followed by the issue's invariants (as
/deliver passes them).

**Major decisions: ask first.** Before any major or critical decision, stop, report it to
the user and ask, before development continues. For example: changing the data model, an
API contract or the acceptance criteria; adding a dependency, service, or authentication;
deleting data or files; rewriting history or force-pushing; anything hard to undo.

## Steps

1. **Pick the diff command.**
   - With a PR number (e.g. `12`), the diff command is `gh pr diff 12`. Run
     `gh pr view 12 --json title,headRefName,baseRefName,state` to confirm the PR exists, then
     `git fetch origin pull/12/head` so its files can be read with
     `git show FETCH_HEAD:<path>`; line numbers refer to that version.
   - Without one, the diff command is `git diff main...HEAD`: the current branch's changes
     since it left main. Files can be read from the working tree.
   - If the first argument is not a number, stop and ask. If the diff is empty, say so and stop.

2. **Run all three reviewers in parallel.** In a single message, launch the `bug-hunter`,
   `performance-reviewer` and `security-reviewer` subagents. Give each the same brief, which
   replaces the scope in its own instructions:
   - The diff command to run, exactly as chosen in step 1, and how to read full files
     (`git show FETCH_HEAD:<path>` for a PR, the working tree otherwise).
   - The PR title, if there is one, so it knows what the change is meant to do.
   - To review only the changed lines and the code they affect, from its own angle, and to
     answer in its usual one-line format, or `No findings.`
   - The issue's invariants, when given: a change that lets one break is at least high.
   - The principles new code must keep: no speculative scaffolding or needless
     abstraction, structured input parsed into strict types at the boundary, and
     malformed input rejected loudly, never patched up or quietly dropped. Breaking one
     is a finding from the reviewer's own angle.
   - To review by reading only: never run scripts, tests or anything that calls a real API
     (`pnpm try:anthropic`), since those calls spend the key owner's credit.

   Do not review the code yourself or add findings of your own: the review is what the
   three agents report.

3. **Merge.** Once all three have answered:
   - Group the findings by severity: critical, high, medium, low.
   - Merge duplicates: findings on the same file and line, or the same underlying problem,
     become one entry. Keep the highest severity, the clearest fix, and list every
     reviewer that raised it.
   - Drop a finding only if its file or line is not in the diff or it is plainly wrong when
     you check the code; say how many you dropped and why in one line.

4. **Write the review**, in this form and nothing else:

   ```
   ## Review: <PR #N: title | branch-name vs main>

   ### Critical
   - `path/to/file.ts:LINE`: what is wrong. **Fix:** one-line fix. _(bug-hunter, security-reviewer)_

   ### High
   ...

   ### Medium
   ...

   ### Low
   ...

   **Verdict: <APPROVE | APPROVE WITH SUGGESTIONS | REQUEST CHANGES>**: one sentence why.
   ```

   - Leave out any severity with no findings. If no reviewer found anything, write
     `No findings.` in place of the sections.
   - Verdict: **REQUEST CHANGES** if there is any critical or high finding;
     **APPROVE WITH SUGGESTIONS** if there are only medium or low ones; **APPROVE** if there
     are none.

This skill only reports. Do not edit files, commit, push, or post comments on the PR.
