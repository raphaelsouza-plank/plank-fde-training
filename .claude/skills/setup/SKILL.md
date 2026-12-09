---
name: setup
description: Starts a WorkBot task from a description. Drafts a Linear issue for the WorkBotSquad team with 2 to 5 acceptance criteria, asks for its size label and due date, shows the draft and waits for approval, then creates the issue in Todo, a branch named like the existing ones, and a commit adding the ticket to docs/backlog.md. Use when the user wants to start, file or set up a new task, or runs /setup <task description>.
argument-hint: <task description>
---

# Set up a task

Task description: `$ARGUMENTS`

Linear: workspace WorkBot-Raphael-Souza, team **WorkBotSquad** (key `WB`). Ticket ids go in
commit subjects only, as `(WB-N)` at the end, never in code, docs or branch names.

**Major decisions: ask first.** Before any major or critical decision, stop, report it to
the user and ask, before development continues. For example: changing the data model, an
API contract or the acceptance criteria; adding a dependency, service, or authentication;
deleting data or files; rewriting history or force-pushing; anything hard to undo.

## Steps

1. **Check.** If the description is empty, ask for one and stop. If the working tree has
   uncommitted changes, stop and ask. Otherwise update main:
   `git switch main && git fetch origin && git pull --ff-only`.

2. **Look for duplicates.** Search Linear with `list_issues` (team WorkBotSquad, a
   `query` of two or three keywords from the description). If an open issue already
   covers the task, show it and ask whether to go on; stop on no.

3. **Draft the issue** from the description. Where it leaves out something the criteria
   need (a route, a field, a limit), ask instead of inventing it.
   - **Title:** a short name in the style of the existing tickets ("Intake Form",
     "Requests Filters", "PostHog MCP Server").
   - **Acceptance criteria:** 2 to 5, numbered. Each is one sentence a test can check:
     name the route, file, function, status code or visible text it is about. No
     implementation steps, no "should work well".
   - **Live API calls:** a criterion that needs a real API key (a live call to Anthropic or
     another paid API) costs the key owner's credit. Use one only when the task can't be
     checked any other way, at most one such criterion per issue, and phrase it as a single
     small call (for example "`pnpm try:anthropic \"Say hi\"` prints a reply"). Every
     other criterion must be checkable by tests with a fake `fetch`. When the draft has
     such a criterion, say so in step 4: /implement will ask before making the call,
     with what it does and its estimated cost.
   - **Type label:** `Feature` for new behaviour, `Improvement` for a change to something
     that exists, `Bug` for a fix.
   - **Size label:** ask the user which one to use. List the labels in the team's `Size`
     group (`list_issue_labels`, team WorkBotSquad; today `S` and `M`) and suggest one:
     `S` for one small area with at most 2 criteria, otherwise `M`.
   - **Due date:** ask the user for one, as `YYYY-MM-DD`, or none. Don't make one up.
   - **Priority:** High, unless the description says otherwise.
   - **Branch:** a prefix from the type, then the title in kebab-case, at most 5 words:
     `feature/` (Feature), `update/` (Improvement), `fix/` (Bug), `docs/` (documentation
     only). Examples already used: `feature/intake-funnel`, `feature/posthog-mcp`,
     `fix/day1-findings`, `update/landing-page`, `docs/backlog`. Check with
     `git branch -a` that it exists neither locally nor on origin; if it does, pick
     another short name.

4. **Show the draft and wait.** Print the title, the numbered criteria, the labels,
   the priority, the due date (or none), the status (Todo) and the branch name, then ask
   for approval. Ask for the size label and the due date in the same message, if the
   user hasn't given them yet. Apply any edits and show the result again. On no, stop.
   **Create nothing before the user says yes.**

5. **Create the issue** with `save_issue`: `team` WorkBotSquad, the title, the
   description as the numbered criteria (`1. …` on separate lines, nothing else),
   `labels` [type, size], the priority (High = 2, Medium = 3, Low = 4), `state` Todo,
   and `dueDate` (`YYYY-MM-DD`) when the user gave one.
   Note the new issue's id (`WB-N`) and URL.

6. **Create the branch** from the latest main:
   `git switch --no-track -c <branch> origin/main`.

7. **Add it to the backlog.** In `docs/backlog.md`, add the ticket at the end of the
   `## Todo` section (just before `## Backlog`), in the same format as the others and
   without the ticket id:

   ```md
   ### <Title>

   <Priority> · <Size> · <Type>

   1. <criterion>
   2. <criterion>
   ```

   Also add it to the `## Not built yet` section of `docs/explain-like-five.md`: the
   title and a simple picture in bold, then one or two plain sentences about what it will
   do, in the `/explainlikeiam5` style. /implement writes the full entry once it is built.

   Commit both on the new branch as `Add <title> to the backlog (WB-N)`. This skill
   stops at this local commit: do not run `git push`, `gh pr create` or anything else
   that publishes the branch.

8. **Report** the issue id and URL, the branch, and the criteria. End with exactly one
   line in this form, for skills that chain after this one:

   `SETUP: WB-N | <issue URL> | <branch>`
