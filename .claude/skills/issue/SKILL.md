---
name: issue
description: Drafts a WorkBotSquad Linear issue from a task description, with 2 to 5 acceptance criteria (user stories, plus technical, live-call or manual criteria when the description gives them) and the invariants that must always hold, questions anything unclear, asks for its size label and due date, shows the draft and waits for approval, then creates the issue in Todo. Touches no git branch or file. Use when the user wants to file or draft a ticket, or runs /issue <task description>; /development-loop runs it first.
argument-hint: <task description>
---

# Create a Linear issue

Task description: `$ARGUMENTS`

Linear: workspace WorkBot-Raphael-Souza, team **WorkBotSquad** (key `WB`). Ticket ids go in
commit subjects only, as `(WB-N)` at the end, never in code, docs or branch names.

This skill only drafts and creates the issue in Linear. It changes no file and no branch:
`/setup WB-N` makes the branch and the backlog commit afterwards.

**Major decisions: ask first.** Before any major or critical decision, stop, report it to
the user and ask, before development continues. For example: changing the data model, an
API contract or the acceptance criteria; adding a dependency, service, or authentication;
deleting data or files; rewriting history or force-pushing; anything hard to undo.

## Steps

1. **Check.** If the description is empty, ask for one and stop.

2. **Look for duplicates.** Search Linear with `list_issues` (team WorkBotSquad, a
   `query` of two or three keywords from the description). If an open issue already
   covers the task, show it and ask whether to go on; stop on no.

3. **Read what the task touches**, enough to write criteria that are true: the code or
   docs the description names, and `AGENTS.md`. Look for anything in the description
   that clashes with what exists (a value the data model doesn't have, a setting an
   earlier ticket chose differently, a paid endpoint with no access rule). Don't design
   the implementation; that belongs to /implement.

4. **Draft the issue** (see "Writing the criteria" below):
   - **Title:** a short name in the style of the existing tickets ("Intake Form",
     "Requests Filters", "PostHog MCP Server", "API Intake", "Explain Command").
   - **Acceptance criteria:** 2 to 5, numbered, user stories first, then the technical,
     live-call and manual criteria the description gives.
   - **Invariants:** 1 to 4 rules that must hold in every case, whatever the input (see
     "Writing the invariants" below).
   - **Type label:** `Feature` for new behaviour, `Improvement` for a change to something
     that exists, `Bug` for a fix.
   - **Size label:** ask the user. List the labels in the team's `Size` group
     (`list_issue_labels`, team WorkBotSquad; today `S` and `M`) and suggest one: `S` for
     one small area with at most 2 criteria, otherwise `M`.
   - **Due date:** ask the user for one, as `YYYY-MM-DD`, or none. Don't make one up.
   - **Priority:** High, unless the description says otherwise.

   Where the description leaves out something a criterion or an invariant needs, is
   unclear or incomplete, or clashes with what exists, ask instead of inventing it, in
   the same message as the approval (step 5).
   Past examples: who may call a paid endpoint (the same key as `/api/requests`, or
   open), a value the model doesn't have ("normal" priority, when priorities are low,
   medium, high and urgent), and which account a live call bills (the API key, or the
   Claude Code sign-in).

5. **Show the whole draft, then ask with choices.** This is the lock: no code is written
   until the outcome, the invariants and the criteria are unambiguous. The one rule that
   must hold: **the user sees the entire issue description, every criterion and
   invariant in full, before approving.** Never summarize, shorten, merge or leave one
   out ("criteria 3–5 as before" is not allowed).
   - First write the draft in your reply as plain text, in this form, exactly as
     `save_issue` will store it:

     ```
     Title: <title>
     Labels: <type>, <size or "size?">  ·  Priority: <priority>  ·  Status: Todo
     Due date: <YYYY-MM-DD, none, or "?">

     Description (as it will be saved):
     1. <criterion, in full>
     2. <criterion, in full>

     Invariants:
     - <invariant, in full>

     Live call: <which criteria, and which account pays> (or none)
     Manual: <which criteria> (or none)
     ```

   - Then ask with `AskUserQuestion`, so the user answers by selecting. The dialog can
     hide the text above it, so the approval question's own text repeats the whole
     description (the numbered criteria and the invariants, word for word), and its
     options are "Approve" and "Change something" (the user types the change in Other).
     In the same call, one question each, up to 4 in all:
     - **Size:** the labels in the team's `Size` group as options, the suggested one
       first and marked "(Recommended)".
     - **Due date:** "None", plus 2 or 3 likely dates as `YYYY-MM-DD` (today, the end
       of this week, a week from today); the user types another in Other.
     - **Each open question from step 4,** with 2 to 4 concrete options, your
       recommendation first.

     When there are more than 4 questions, ask the rest in a second call, after the
     first is answered.

   - If the user asks for changes, apply them, write the **whole** draft again in the
     same form (not only the parts that changed) and ask for approval again the same
     way. On no, stop. **Create nothing before the user approves the draft as last
     shown.**

6. **Create the issue** with `save_issue`: `team` WorkBotSquad, the title, the
   description exactly as last shown under "Description (as it will be saved)": the
   numbered criteria (`1. …` on separate lines), then a line `Invariants:` and one
   `- …` line per invariant, nothing else,
   `labels` [type, size], the priority (High = 2, Medium = 3, Low = 4), `state` Todo,
   and `dueDate` (`YYYY-MM-DD`) when the user gave one. Note the new issue's id (`WB-N`)
   and URL.

7. **Report** the issue id, URL, criteria and invariants, and any decision the user made
   in step 5 (so the skills after this one know it). End with exactly one line in this form, for
   skills that chain after this one:

   `ISSUE: WB-N | <issue URL> | <title>`

## Writing the criteria

Every criterion is something a person or a test can check, with a visible outcome. There
are four kinds. Most issues are user stories only; the other three appear only when the
description asks for them.

### 1. User stories (the default)

`As a <who>, I can <do what>, so that <why>.` The who is a real person: an employee, a
support agent, an admin, or the developer for tooling, tests and deployment work.

- Say what that person sees or can do, not how it is built: no file names, functions,
  routes, status codes, libraries or tests.
- Name the outcome, so it can be checked: "sees the 200-dollar limit and the policy it came
  from", "gets a clear message instead of an error", "shows on /requests". Never "works
  well" or "is fast".
- Use real numbers from the description: limits, counts, lengths.
- One behaviour per story. Split "and also" into two criteria.

Good, from earlier tickets:

- "As an employee, I can send WorkBot a message written like an email, greeting and
  sign-off included, and it files a request that shows on /requests, with a title under
  120 characters that names the issue, the team that owns it and a priority."
- "As an employee, I get either APPROVED and the reply, or, after at most two rounds of
  revisions, NOT APPROVED with the latest draft and the remaining edits, so a person can
  finish it."
- "As the developer, I can follow a trace of every tool call and handoff between the
  agents, with the agent that made it and the time."

Too vague: "As a user, the intake works with emails." (Who? What do they see?)
Too technical for a story: "POST /api/intake returns 201." (That is a technical
criterion, and only when the user wrote it.)

### 2. Technical criteria (only when the description gives them)

When the description spells out a criterion ("Notes: one of the criteria is…",
"Technical notes: …", "pnpm test shows…"), keep it as its own criterion, close to the
user's wording, with its technical terms: commands, test names, limits, routes, field
names. Never add technical criteria of your own: how to build it belongs to /implement.

Good, from earlier tickets:

- "pnpm test shows guardrail blocking an unsourced fact and a REVISE without numbered
  edits, and foreground setting run_in_background: false on an Agent call."
- "The small model triages and the request schema validates what it returns, so a title
  over 120 characters fails before it reaches the database. POST /api/intake takes
  { message }, 10 to 10,000 characters long, and answers 201 with the request."
- "Tests cover 3 end-to-end cases with a scripted run: one approved, one not approved and
  one with an error."

### 3. Live-call criteria (at most one kind of check per issue)

A criterion that needs a real model or paid API spends the key owner's credit, or the
user's Claude subscription. Use one only when the description asks for it or the task
can't be checked any other way. Phrase it as one small check, name the model and what
must come back, and keep every other criterion checkable by tests with a fake `fetch` or
a scripted model.

Good, from earlier tickets:

- "pnpm test:live passes: on the small model, a real message about a printer is triaged
  to team operations, with a high or medium priority and a title that names the printer
  or its labels."
- "pnpm test:live passes: the real pipeline on Haiku runs the researcher first, the writer
  before the last editor, and the reply contains 200."

In step 5, say which criteria need a live call and which account pays: the API key
(`ANTHROPIC_API_KEY`) or the Claude Code sign-in (subscription usage). /implement asks
again before the call, with its estimated cost.

### 4. Manual criteria (when the user will check it by hand)

When the description says a criterion is tested manually, keep it as written and end it
with "(Tested manually.)". /implement and /deliver report it as MANUAL: the user's to
check, neither passed nor failed, and never a reason to loop back.

Good, from an earlier ticket:

- "pnpm explain "Why was my refund only 200 dollars when I paid 250?" traces the researcher, the
  writer and the editor as it happens, and prints an approved reply that contains the
  200-dollar limit. (Tested manually.)"

### Order and count

User stories first, then technical, live-call and manual criteria, 2 to 5 in all. If the
description gives more than 5, merge the closest ones and say so in step 5 rather than
dropping any.

## Writing the invariants

An invariant is a rule that holds for every input and every path, not one scenario: what
must never happen, or must always be true, at a boundary (a route, a form, a model's
reply, the database). A test or a reviewer can try to break it. Write it plainly, with
the real limits; take it from the description and from rules the touched code already
keeps (for example the hourly budget on a paid route), and ask about any
you are unsure of rather than inventing one.

Good:

- "A title over 120 characters is rejected before it reaches the database."
- "A paid route checks the IP's hourly budget before any model call, and a refused
  request is never counted."
- "A malformed model reply fails the request with a message; it is never patched up and
  stored."

Too vague: "The data stays valid." (Which data? Valid how?)
