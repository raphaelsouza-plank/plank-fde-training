---
name: setup
description: Starts a WorkBot task from a description. Drafts a Linear issue for the WorkBotSquad team with 2 to 5 acceptance criteria written as plain-language user stories, asks for its size label and due date, shows the draft and waits for approval, then creates the issue in Todo, a branch named like the existing ones, and a commit adding the ticket to docs/backlog.md. Use when the user wants to start, file or set up a new task, or runs /setup <task description>.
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
   need (who it is for, a limit, what happens on an error), ask instead of inventing it.
   - **Title:** a short name in the style of the existing tickets ("Intake Form",
     "Requests Filters", "PostHog MCP Server").
   - **Acceptance criteria:** 2 to 5, numbered, written as **user stories** in plain
     words: `As a <who>, I can <do what>, so that <why>.` The who is a real person:
     an employee, a support agent, an admin, or the developer for tooling and
     deployment work. Describe what that person sees or can do, never how it is built:
     no file names, functions, routes, status codes, libraries or tests. Each story must
     still be checkable, by a person trying it or by a test, so name the visible
     outcome ("sees the $200 limit and the policy it came from", "gets a clear message
     instead of an error"). No "should work well".
   - **Technical criteria only when given.** When the description itself spells out a
     criterion (for example "Notes: one of the criteria is that `pnpm build` prerenders
     `/chat` with no conversation id"), keep it as its own criterion, close to the
     user's wording, technical terms included. Never add technical criteria of your own:
     the implementation details belong to /implement, which maps each story to code and
     tests.
   - **Live API calls:** a criterion that needs a real API key (a live call to Anthropic or
     another paid API) costs the key owner's credit. Use one only when the task can't be
     checked any other way, at most one such criterion per issue, and phrase it as a single
     small check a person makes (for example "As an employee, I can ask the chat a
     question and get an answer from the real model"). Every other criterion must be
     checkable by tests with a fake `fetch`. When the draft has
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

   Then run `/explainlikeiam5 WB-N` with the Skill tool: it adds the ticket to the
   `## Not built yet` section of `docs/explain-like-five.md`, in its own style.
   /implement runs it again to write the full entry once the ticket is built.

   Commit both on the new branch as `Add <title> to the backlog (WB-N)`. This skill
   stops at this local commit: do not run `git push`, `gh pr create` or anything else
   that publishes the branch.

8. **Report** the issue id and URL, the branch, and the criteria. End with exactly one
   line in this form, for skills that chain after this one:

   `SETUP: WB-N | <issue URL> | <branch>`
