---
name: pr-review
description: Reviews a WorkBot pull request, or the current branch when no PR number is given, by running the bug-hunter, performance-reviewer, security-reviewer and brief-reviewer subagents in parallel, then writes one review with the findings grouped by severity, duplicates merged, and ends with the verdict line; in an interactive session it then asks, in a dialog, which findings to fix, and fixes those. Use when the user asks for a PR or code review, or runs /pr-review [pr-number].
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
     `gh pr view 12 --json title,headRefName,headRefOid,baseRefName,state` to confirm the
     PR exists and note its head commit, then `git fetch origin pull/12/head` so its files
     can be read with `git show <head commit>:<path>`; line numbers refer to that
     version. Name the commit, not FETCH_HEAD, which another review running beside this
     one can move. When the working tree is already at that commit (`git rev-parse HEAD`
     prints it, as in the merge queue's review session), skip the fetch and read files
     from the working tree.
   - Without one, the diff command is `git diff main...HEAD`: the current branch's changes
     since it left main. Files can be read from the working tree.
   - If the first argument is not a number, stop and ask. If the diff is empty, say so and stop.

2. **Run all four reviewers in parallel.** In a single message, launch the `bug-hunter`,
   `performance-reviewer`, `security-reviewer` and `brief-reviewer` subagents. Give each
   the same brief, which replaces the scope in its own instructions:
   - The diff command to run, exactly as chosen in step 1, and how to read full files
     (`git show <head commit>:<path>` for a PR, the working tree otherwise).
   - The PR number, if there is one, so `brief-reviewer` can read its brief.
   - The PR title, if there is one, so it knows what the change is meant to do.
   - To review only the changed lines and the code they affect, from its own angle, and to
     answer in its usual one-line format, or `No findings.`
   - The issue's invariants, when given: a change that lets one break is at least high.
     `brief-reviewer` also gets them, with the criteria when given, as the brief of a
     change without a PR.
   - The principles new code must keep: no speculative scaffolding or needless
     abstraction, structured input parsed into strict types at the boundary, and
     malformed input rejected loudly, never patched up or quietly dropped. Breaking one
     is a finding from the reviewer's own angle.
   - To review by reading only: never run scripts, tests or anything that calls a real API
     (`pnpm try:anthropic`), since those calls spend the key owner's credit.

   Do not review the code yourself or add findings of your own: the review is what the
   four agents report.

3. **Merge.** Once all four have answered:
   - Group the findings by severity: critical, high, medium, low.
   - Merge duplicates: findings on the same file and line, or the same underlying problem,
     become one entry. Keep the highest severity, the clearest fix, and list every
     reviewer that raised it.
   - Drop a finding only if its file or line is not in the diff or it is plainly wrong when
     you check the code; say how many you dropped and why in one line.
   - Keep `for a person` on every finding `brief-reviewer` marked so, with its Decide
     question in place of a fix.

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

   **Verdict: <APPROVE | APPROVE WITH SUGGESTIONS | REQUEST CHANGES | NEEDS A PERSON>**: one sentence why.
   ```

   A finding for a person reads
   ``- `path:LINE`: what is wrong. **For a person:** the question. _(brief-reviewer)_``.

   - Leave out any severity with no findings. If no reviewer found anything, write
     `No findings.` in place of the sections.
   - Verdict: **NEEDS A PERSON** if any finding is for a person; otherwise
     **REQUEST CHANGES** if there is any critical or high finding;
     **APPROVE WITH SUGGESTIONS** if there are only medium or low ones; **APPROVE** if there
     are none.
   - The verdict line is the review's last line, with nothing after it: the fleet's merge
     queue reads the verdict from it.

5. **Choose what to fix.** When there are findings and the `AskUserQuestion` tool is
   available, ask which to fix. Without it (a `claude -p` run, such as the merge queue's
   review), stop here: the review ends at its verdict line.
   - One `multiSelect` question per severity that has findings, critical first, up to 4
     questions in one call. Each option is one finding: the label is its `file:line`
     (with "(Recommended)" on critical and high ones), the description is the problem
     and its fix, in a sentence each. A severity with more than 4 findings, or more than 4
     severities, goes in another call after the first is answered.
   - A finding for a person is not an option: it is a question only the user can answer.
     List those in the text above the dialog, and fix nothing for them until the user
     answers.

6. **Fix the chosen findings.** Only on the branch under review: with a PR number, the
   current branch must be its `headRefName` with a clean working tree; otherwise say
   which branch to switch to and stop, fixing nothing.
   - Judge each chosen finding against the code first: if it is plainly wrong, don't
     change the code, and say why.
   - Make each fix, then run `pnpm check`, `pnpm test:unit`, `pnpm build` and
     `pnpm test:e2e`, each after the one before passes. A fix that breaks the gate is
     reverted and reported as not fixed.
   - Commit as `Fix <what>`, ending the subject with the branch's ticket id, `(WB-N)`,
     when its commits carry one. Never push or post on the PR: the caller does that.
   - End with one line per chosen finding: its `file:line` and fixed (with the commit),
     not fixed (why), or dropped (why it is wrong). The findings not chosen stay as the
     review left them.
