---
name: setup
description: Sets up the work for an existing WorkBotSquad Linear issue. Reads the issue, creates a branch named like the existing ones from the latest main (or from the branch --base names, to stack it on unmerged work), adds the ticket to docs/backlog.md and its "Not built yet" entry to docs/explain-like-five.md, and commits both. Creates no issue (that is /issue) and never pushes. Use after /issue, or when the user runs /setup <WB-N> [--base <branch>].
argument-hint: <WB-N> [--base <branch>]
---

# Set up an issue's branch

Arguments: `$ARGUMENTS`: the issue id (`WB-N`), created by `/issue`, then optionally
`--base <branch>`: the branch to start from instead of main, to stack this ticket on a
branch that isn't merged yet (its PR then targets that branch, see `/deliver`). Without
it the base is `main`.

Linear: workspace WorkBot-Raphael-Souza, team **WorkBotSquad** (key `WB`). Ticket ids go in
commit subjects only, as `(WB-N)` at the end, never in code, docs or branch names.

**Major decisions: ask first.** Before any major or critical decision, stop, report it to
the user and ask, before development continues. For example: changing the data model, an
API contract or the acceptance criteria; adding a dependency, service, or authentication;
deleting data or files; rewriting history or force-pushing; anything hard to undo.

## Steps

1. **Check.**
   - Without an issue id, stop and ask for one, or point to `/issue <description>` to
     create one.
   - If the working tree has uncommitted changes, stop and ask what to do with them, for
     example carry them onto the new branch as the ticket's first commit (a dependency
     the user added), or leave them.
   - Update the base: `git fetch origin`, then, for `main`, `git switch main && git pull
--ff-only`. A `--base` branch must exist on origin (`git rev-parse --verify
origin/<base>`); if it doesn't, stop and ask (push it first).

2. **Read the issue** with `get_issue`: its title, URL, labels (type and size), priority,
   numbered acceptance criteria and invariants. If it isn't in Todo or Backlog, say so
   and ask whether to go on.

3. **Name the branch:** a prefix from the type label, then the title in kebab-case, at
   most 5 words: `feature/` (Feature), `update/` (Improvement), `fix/` (Bug), `docs/`
   (documentation only). Examples already used: `feature/intake-funnel`,
   `feature/posthog-mcp`, `fix/day1-findings`, `update/landing-page`, `docs/backlog`,
   `feature/api-intake`. Check with `git branch -a` that it exists neither locally nor
   on origin; if it does, pick another short name.

4. **Create the branch** from the latest base:
   `git switch --no-track -c <branch> origin/<base>` (`origin/main` without `--base`).

5. **Add it to the backlog.** In `docs/backlog.md`, add the ticket at the end of the
   `## Todo` section (just before `## Backlog`), in the same format as the others and
   without the ticket id, with the criteria and invariants exactly as in the issue (leave
   out the `Invariants:` part for an older issue without any):

   ```md
   ### <Title>

   <Priority> · <Size> · <Type>

   1. <criterion>
   2. <criterion>

   Invariants:

   - <invariant>
   ```

   Then run `/explainlikeiam5 WB-N` with the Skill tool: it adds the ticket to the
   `## Not built yet` section of `docs/explain-like-five.md`, in its own style. Never
   write that entry yourself. /implement runs it again to write the full entry once the
   ticket is built.

   Commit both on the new branch as `Add <title> to the backlog (WB-N)`. This skill
   stops at local commits: do not run `git push`, `gh pr create` or anything else that
   publishes the branch.

6. **Report** the issue id and URL, the branch, its base and the criteria. End with exactly one
   line in this form, for skills that chain after this one:

   `SETUP: WB-N | <issue URL> | <branch>`
