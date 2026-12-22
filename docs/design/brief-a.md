# Brief A: support tickets answered in the help desk

## The brief, as given

- **The work:** short customer tickets about orders (where is it, change it, return it, refund it), answered in the help desk the support team already uses.
- **The scale:** 10,000 tickets a day, so the design needs a queue and a concurrency limit.
- **The speed:** an automatic reply within a minute, so the small model goes first.
- **The team:** 2 engineers, so the design keeps few moving parts and reuses WorkBot's.
- **The money rule:** support may refund up to 200 dollars alone; above that, Finance approves first, and a larger refund is never split to stay under the limit (`content/knowledge/policies/refunds.md`).

## 1. Architecture

**Bottom line:** one agent with tools, the resolver, answers each ticket on the small model. A
single call before it (triage) and one after it (judge) decide whether it should answer and
whether its answer may go out. Money is a separate agent, the actor, which only acts on a
proposal that code has checked against the refund policy. Above 200 dollars, a person in
Finance approves first. Everything runs as 3 workflows on WorkBot's stack, and the help desk
stays the channel.

### Workflows

Each loop is one Inngest function. Inngest is the queue: a ticket is an event, and each
function's concurrency limit caps how many run at once.

**Resolve** (on `ticket/received`, sent by the help desk's webhook; at most 50 at once, which covers a peak of 5 times the average 7 tickets a minute with a minute each, assuming no retries). The webhook route reads its secret through `config`, checks the help desk's signature over the raw body in constant time, refuses a body over 64 KB or a delivery older than 5 minutes, and parses the payload with a strict Zod schema, answering 400 to anything else. The event's id is the help desk's ticket and update ids, so a delivery sent twice starts one run.

1. `triage`: the triage call reads the ticket and returns its kind, its language and whether it is sensitive (a complaint, a legal threat, a person's data) or raises more than one issue. Code then reads the kind's switch (off, shadow or on) and its confidence bar in the help desk, clamps the bar to 0.8 at least, treats a missing or unreadable switch or bar as off, and reads the ticket's customer: the help desk's authenticated requester, never a name or an email written in the ticket. Unknown or off: hand to escalate. Sensitive or multi-issue: the resolver and the judge still run, but only to draft for a person; the draft and any proposal go to escalate as an internal note, and nothing is sent or refunded on its own.
2. `resolve`: the resolver drafts the reply with its tools, and returns it with a structured promised refund (an amount or none), parsed with Zod. Its `lookup_order` reads only the ticket's customer's orders. It may call `propose_refund` once per ticket, which only stores a proposal; a retried step gets the stored proposal back.
3. `judge`: the judge grades the draft against the ticket and the sources it cites, and fails a draft that promises anything but the proposed refund (a resend, a discount, an exception). Under the kind's confidence bar (see section 2), or for a sensitive or multi-issue ticket: hand to escalate, with the draft as an internal note.
4. `check-refund`: when there is a proposal, code checks it against the refund policy (see "Where money is guarded"). There are 3 outcomes:
   - **Within 200 dollars:** go on to `act`.
   - **Above 200 dollars:** hand to escalate for Finance.
   - **Refused** (no such order, another customer's, more than was paid, or nothing to refund): hand to escalate with the reason. The draft, which may promise a refund, is never posted.
5. `act`: in `on` mode only, the actor issues the checked refund through the payment provider. In shadow mode no money moves; the proposal goes into the internal note for a person.
6. `reply`: code posts the reply only when the refund's real outcome matches the draft's promised refund: issued with that amount, or none promised and none proposed. Otherwise it hands to escalate. The reply goes out as a public reply in `on` mode, or as an internal note in shadow mode.

**Ends:** replied, escalated, or failed after 3 retries a step. A failed run goes to a person as escalated, and when `act` had started, the note says the refund's status is unknown. The person must look the refund up at the payment provider by the proposal id before refunding by hand.

**Escalate** (on `ticket/escalated`):

1. `hand-over`: the ticket is assigned to the human queue in the help desk with an internal note: the reason, the draft, its sources and any refund proposal.
2. For a proposal that `check-refund` passed and marked above 200 dollars, and only for one: `ask-finance` puts it on Finance's approval page (to build), and the run waits up to 3 days for `refund/decided`. A proposal that reached escalate any other way (from triage or the judge) goes to the person only, never to Finance.
   - Only that page's route writes the decision and sends `refund/decided`, for a signed-in member of Finance who isn't the ticket's handler.
   - The decision is stored on the proposal's row first: the approver, the amount approved and the time.
   - **Approved for the proposal's amount, with the kind's switch `on`:** `act` runs the actor on that proposal. Code reads the approval from the row; the model never passes it. In shadow mode the approval goes into the internal note and no money moves.
   - **Rejected, or no answer in 3 days:** no money moves, and the ticket's note says why.

**Ends:** handed over, refund approved and issued, refund rejected, or expired. Once a ticket is handed over without a refund in flight, anything the person then does in the help desk is outside the system.

**Learn** (every night, `cron("0 2 * * *")`):

1. `sample`: it picks the day's tickets that a person edited, reopened or rated badly, plus a random 10% of the day's automatic replies.
2. `grade`: the judge scores each edited reply against what the person finally sent, and each sampled automatic reply against the ticket, its sources and what the customer did next (a reopen, a rating). The share of the sampled automatic replies it fails is the kind's error rate.
3. `propose-cases`: low scores become candidate golden cases, with names, emails, phone numbers, addresses, payment details and order numbers redacted by code before anything is written to git; the person who accepts a case checks it again.
4. `report`: ops gets the day's numbers by kind in the outbox: automatic share, judge pass rate, error rate on the sample, escalations, refunds and their dollars, cost.

A person accepts a candidate into the golden set. By WorkBot's convention, a new prompt version gets traffic only after the eval passes on that set; nothing in `setShares` enforces it. Turning a kind off, to shadow or on stays a person's switch in the help desk.

**Ends:** reported (a failed step retries 3 times; the next night starts fresh).

### Diagram

```mermaid
flowchart LR
  customer["Customer"] --> helpdesk["Help desk<br/>tickets, history, macros,<br/>per-kind switch"]
  helpdesk -- "webhook: ticket/received" --> resolve

  subgraph engine["Inngest: queue, steps, retries, waits"]
    subgraph resolve["Resolve: at most 50 at once"]
      triage["triage<br/>Haiku, 1 call"] --> resolver["resolver<br/>Haiku, tools"]
      resolver --> judge["judge<br/>Haiku, 1 call"]
      judge --> check{"check-refund<br/>policy in code"}
      check -- "within 200 dollars, on mode" --> actor["actor<br/>Haiku, one bound refund tool"]
    end
    subgraph escalate["Escalate"]
      handover["hand-over<br/>internal note"] --> finance{"Finance approves?<br/>wait up to 3 days"}
    end
    subgraph learn["Learn: nightly"]
      sample["sample"] --> grade["judge grades"] --> cases["candidate golden cases"]
    end
  end

  triage -- "switched off or unknown" --> handover
  judge -- "under the kind's bar, or sensitive or multi-issue: draft for a person" --> handover
  check -- "above 200 dollars or refused" --> handover
  finance_page["Finance approval page<br/>signed in"] -- "refund/decided" --> finance
  finance -- "approved" --> actor
  actor --> payments["Payment provider"]
  resolver -- "read only" --> orders["Order system"]
  resolver --> kb["Knowledge base<br/>faq and policies"]
  resolve -- "reply or internal note" --> helpdesk
  escalate -- "assign to a person" --> helpdesk
  resolve --> db[("Postgres<br/>ticket state, proposals,<br/>traces, prompts")]
  learn --> db
```

### Agents

| Agent    | Pattern                                    | Model            | Tools                                                                                                                                                        | Limits                            |
| -------- | ------------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| triage   | Single call, structured output             | claude-haiku-5-5 | None                                                                                                                                                         | 1 step, 0.001 dollars, 5 seconds  |
| resolver | Agent loop (`runAgent`)                    | claude-haiku-5-5 | `find`, `cat` over faq and policies; `lookup_order` (read only, bound by code to the ticket's customer); `propose_refund` (stores a proposal, moves nothing) | 6 steps, 0.02 dollars, 25 seconds |
| actor    | Agent loop over checked proposals only     | claude-haiku-5-5 | `issue_refund`, bound by code to the one checked proposal: no id, amount or approval for the model to choose; `add_note` (help desk internal note)           | 3 steps, 0.01 dollars, 5 seconds  |
| judge    | Single call, structured output (evaluator) | claude-haiku-5-5 | None                                                                                                                                                         | 1 step, 0.002 dollars, 5 seconds  |

The worst path through resolve is 5 + 25 + 5 + 5 = 40 seconds of model time. That leaves
20 seconds of the brief's minute for the webhook, the queue, the database and the help desk's
reply call. The minute holds for a run without retries; a retried step can pass it. A ticket
that needs more than its limits goes to a person, not to a bigger model.

**Cost, estimated on Haiku** (0.10 dollars per million input tokens, 0.50 per million output,
from `ANTHROPIC_MODELS` in `src/lib/providers.ts`), with the brief's assumptions, set out in
section 3 under "The numbers, and what they assume": about 0.00128 dollars a ticket, or about
12.8 dollars a day at 10,000 tickets, against a budget of 30 dollars a day. The limits cap the worst ticket at about 0.033 dollars per attempt: `runAgent` checks its dollar limit before each step, so it can pass it by one step, and a retried step pays again.

### Where money is guarded

No prompt or model reply can move money: the model proposes, code disposes.

1. **The resolver has no tool that moves money.** `propose_refund` only writes a row to `refund_proposals`: ticket, order, amount, reason. It works once per ticket, enforced by a unique key on the ticket. A prompt injected into a ticket can at most make one proposal.
2. **Code checks every proposal** in `check-refund`, a plain function with tests, not a prompt. A proposal is refused unless all of these hold:
   - the order exists and belongs to the ticket's customer, the help desk's authenticated requester, matched to the order's account;
   - the amount is above 0 and at most what was paid minus what was already refunded.
   - The customer's refunds are counted together, across orders and tickets: issued, approved and pending, this one included, over the last 30 days. A larger refund therefore can't be split across tickets or orders to stay under the limit. The 30 days are this design's choice, for Finance to confirm.
   - A rejected, expired or refused proposal stops counting, so a stuck proposal can't lock a customer's refunds.
   - The check runs in one transaction that locks the customer's proposals, so two tickets can't both pass on the same total.
   - Above 200 dollars, it goes to escalate and waits for Finance.
3. **The actor sees only checked proposals,** never the ticket's text. Its one money tool, `issue_refund`, is bound by code to that proposal: it takes no arguments that name an order, an amount or an approval.
4. **`issue_refund` checks again** before calling the payment provider: the same policy, reading the amount and any approval from the proposal's row. An approval counts only when a signed-in member of Finance gave it, for exactly that proposal and amount; `issue_refund` checks the approver's role itself. It sends the proposal id as the idempotency key, so a retried step never pays twice.
5. **The payment provider's key is read only inside `act`,** so no other step can reach it.
6. **Shadow mode moves no money.** `act` runs only in `on` mode, in resolve and in escalate.

Resending an order also costs money. It is left out of this design until it has its own proposal kind, limit, approval rule and idempotency key.

### Data, and why it lives where

| Data                                                                                    | Where                                               | Why                                                                                                          |
| --------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Tickets, conversations, customer history, macros, each kind's switch and confidence bar | The help desk                                       | The system of record the support team works in; the design reads a ticket by id and writes replies and notes |
| Orders and payments                                                                     | The order system and the payment provider           | Their owners keep them right; the design reads an order when needed and never copies it                      |
| Ticket state (step, kind, outcome, judge score)                                         | Postgres, a new `tickets` table (to build)          | So a dashboard and the learn loop read one table, as `/admin/inbox` reads `inbox`                            |
| Refund proposals and decisions                                                          | Postgres, a new `refund_proposals` table (to build) | The ledger that the policy check, Finance's approval and the idempotency key all hang on                     |
| Policies and FAQ                                                                        | Git, `content/knowledge`, indexed in `chunks`       | Reviewed like code, already searched by WorkBot's knowledge tools                                            |
| Model calls (tokens, dollars, time, errors; no content)                                 | Postgres, `traces`                                  | Cost and failure alerts, as WorkBot's watch already does                                                     |
| Prompt versions and their traffic split                                                 | Postgres, `prompts`                                 | A/B tests per version, already built                                                                         |
| Golden cases                                                                            | Git, `content/eval`                                 | Reviewed by a person before they count, as `content/eval/golden.json` is                                     |

### Technology

WorkBot's stack, with the help desk kept as the channel.

| Need                            | Choice                                                                                                                                                    | Status   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Channel                         | The current help desk: its webhook in, its API for replies, notes and assignment                                                                          | Keep     |
| Queue, steps, retries and waits | Inngest: events, `step.run`, `step.waitForEvent`, `cron`, a concurrency limit per function                                                                | Reuse    |
| Agent loop with budgets         | `runAgent` in `src/lib/agent.ts`                                                                                                                          | Reuse    |
| Single calls with a schema      | `modelFor` in `src/lib/routing.ts`, called with the AI SDK's generateText and Output.object, as `src/lib/eval.ts` grades                                  | Reuse    |
| Policy and FAQ search           | `knowledgeTools` in `src/lib/knowledge-tools.ts`, with `customerSections`                                                                                 | Reuse    |
| Tracing and cost                | `withTrace` and `traced` in `src/lib/tracing.ts`; the hourly watch in `src/inngest/watch.ts`                                                              | Reuse    |
| Prompt versions                 | `promptOf` and `setShares` in `src/lib/prompts.ts`                                                                                                        | Reuse    |
| Grading                         | `judge` in `src/lib/eval.ts`, its pattern for a ticket judge: it grades the chat against golden cases today, so it needs a ticket's sources and new kinds | Adapt    |
| Messages to ops                 | `notify` in `src/lib/notify.ts`; nothing delivers the outbox yet, so ops reads it on a page until a mail or chat integration sends it                     | Reuse    |
| Help desk client, webhook route | `src/lib/helpdesk.ts` and `src/app/api/helpdesk/route.ts`, with the signature check and the 5-minute replay window                                        | To build |
| Order lookup, refund tools      | `lookup_order`, `propose_refund`, `issue_refund`, `add_note`                                                                                              | To build |
| Finance approval page           | `src/app/admin/refunds/page.tsx`, behind a sign-in WorkBot doesn't have yet                                                                               | To build |
| Policy check                    | `checkRefund(proposal, order, refunded)`, a pure function                                                                                                 | To build |
| Tables                          | `tickets`, `refund_proposals`                                                                                                                             | To build |

### Decision framework

The questions come from Google Cloud's guide to choosing a design pattern for an agentic
system: the task, the latency, the cost and the human involvement. As the guide advises, the
design starts from a single agent and adds a part only where one of those answers demands it.

| Question          | Brief A's answer                                                                          | What it decides                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Task              | Short tickets in a handful of kinds, each answered from a policy and an order             | One agent with tools, the resolver. Not a multi-agent system: no ticket needs two specialists                        |
| Latency           | A reply within a minute                                                                   | The small model first, a step limit that fits the minute, and a person instead of a bigger model when it doesn't fit |
| Cost              | 10,000 tickets a day                                                                      | Haiku throughout, a dollar limit per agent, and the triage call keeps out the tickets that shouldn't be tried at all |
| Human involvement | Refunds above 200 dollars, sensitive or multi-issue tickets, and a reply the judge doubts | Escalate is a workflow of its own that waits days for a person; the help desk's per-kind switch stays a person's     |

Each added part answers one of those rows:

- **Triage** answers cost and human involvement. It is one call, not an agent.
- **The judge** answers human involvement. It is one call, and it only gates.
- **The actor** answers the money rule: a second agent only so that the resolver's tools can't reach money. Its one money tool is bound to the checked proposal, so the model decides only whether to call it and what note to write.

**Build or buy:**

- **Help desk: keep.** The human agents' history and habits are there, and a rollout per kind can be paused there.
- **The help desk's own AI agent: don't buy.** Its refunds would run on the vendor's rules rather than our policy code, and its price per resolution at 10,000 tickets a day is a vendor quote to compare later, not a design input.
- **Workflow engine: buy, already bought.** Inngest gives the queue, the concurrency limit and the 3-day wait. A queue of our own is a second system for 2 engineers.
- **Models: buy.** Anthropic, as WorkBot does.
- **Agent loop, retrieval, tracing, prompts, eval: reuse what WorkBot built.**
- **Policy check: build.** It is a short pure function. A policy engine would be a new service and language for one rule.
- **Help desk client and order and refund tools: build.** Thin wrappers over the vendors' APIs.
- **Finance's approval page and its sign-in: build, or buy the sign-in.** It is the one place a person with authority approves money, so it needs to know who they are; WorkBot has no sign-in today.

### Tradeoffs

- **Keep the help desk.** The alternative is our own support inbox. The price: every reply goes through the help desk's API and its rate limits, and our ticket state is a mirror kept by id.
- **One resolver for every kind.** The alternative is an agent per kind. The price: one prompt holds all the kinds' rules, so a change for returns is tested against refunds too. The eval covers each kind.
- **Haiku first, a person next.** The alternative is retrying on Sonnet. The price: some tickets a bigger model could answer go to a person, in exchange for the minute and about 20 times less per call.
- **A judge on every reply.** The alternative is sampling only in the learn loop. The price: about 0.0004 dollars and up to 5 seconds per ticket, in exchange for no unchecked reply reaching a customer.
- **A second agent for money.** The alternative is giving the resolver the refund tool behind a prompt rule. The price: one more agent and table, in exchange for money that no prompt can reach.
- **Inngest as the queue.** The alternative is a dedicated queue service. The price: a vendor's concurrency and pricing limits at 10,000 events a day, against nothing new to run.
- **Golden cases accepted by a person.** The alternative is learning automatically from edits. The price: a person's review each day, in exchange for the eval never learning a mistake.

## 2. Feature proposal

**Bottom line:** 5 features in 6 weeks, the first 3 the MVP. **In week 3** you get every
ticket triaged and routed, a draft on every ticket of a kind in shadow or on, and the first
kinds allowed to reply on their own once their eval score earns a confidence bar. Nothing
sends in week 1. It costs about 12.8 dollars a day in model calls at 10,000 tickets,
budgeted at 30 dollars a day. Automation is promised as a measured outcome, kind by kind,
never as a number on day one.

### Features, by impact and effort

| #   | Feature                                                                                                                                                        | Impact                                                    | Effort                                                       | Lands  | MVP |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------ | ------ | --- |
| 1   | Triage and routing: every ticket gets its kind, language and sensitivity, and lands in the right queue; every kind starts in shadow                            | High: no ticket waits for a person to read and route it   | Low: one call, the webhook and the help desk client          | Week 1 | Yes |
| 2   | Drafts for the support agents: the resolver drafts each ticket as an internal note, with its sources; a person writes each kind's first golden cases from them | High: agents edit a draft instead of writing from scratch | Medium: the agent loop, the knowledge tools and order lookup | Week 2 | Yes |
| 3   | Confidence bar and automatic replies: the judge grades every draft, and a kind sends on its own only above its bar                                             | High: the first tickets answered within the minute        | Medium: the judge, the per-kind bar and the nightly sample   | Week 3 | Yes |
| 4   | Golden cases from the agents' edits: the learn loop proposes cases, a person accepts them                                                                      | Medium: each kind's eval grows, so it can earn its bar    | Low: one nightly workflow over what week 3 records           | Week 4 | No  |
| 5   | Refunds within policy: proposals, the policy check, the actor and Finance's approval page                                                                      | High: refunds up to 200 dollars without a person          | High: two tables, the payment provider, a sign-in            | Week 6 | No  |

Impact first, then effort: features 2 and 3 have the same impact and effort as each other,
and 3 needs 2's drafts. Refunds come last because they need the most, from you as well as
from us: the payment provider's key, Finance's approvers and the sign-in.

### Confidence bar

The automation rate is an outcome, not a setting. Each kind of ticket has a confidence bar,
set and moved only as the kind's eval score earns it:

- **Week 1: nothing sends.** Every kind is in shadow: triage runs and, from week 2, drafts
  appear as internal notes for the agents.
- **Earning a bar:** a kind can be switched on only when its eval score on its golden cases
  is 0.9 or more. Its drafts then send only when the judge scores them at or above the
  kind's bar, which is never below 0.8.
- **Losing it:** when the nightly sample shows a kind's error rate above the line agreed with you, ops is told the
  next morning and a person switches it back to shadow in the help desk.

Promising 80% automated on day one would mean sending replies the judge would fail.

### What we promise

Each promise is a number, and each is measured.

| Promise         | Target                                                                               | Measured by                                                             |
| --------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Routing time    | 95% of tickets triaged and routed within 10 seconds, from week 1                     | The `tickets` table (to build): received to triaged                     |
| Draft ready     | 95% of tickets of a kind in shadow or on have a draft within 60 seconds, from week 2 | The `tickets` table: received to drafted                                |
| Checked replies | 100% of replies sent on their own scored at or above their kind's bar                | The `tickets` table: the judge's score of every sent reply              |
| Refunds         | 0 refunds above 200 dollars without a Finance approval                               | The `refund_proposals` table (to build): every refund over it names one |
| Cost            | 30 dollars a day of model cost or less, at 10,000 tickets                            | `traces`, with the hourly watch alerting ops when a day passes it       |

### What we measure, without a target

These move with your tickets and your agents, so they are reported, not promised. Their
targets are set with you once the first weeks' numbers are in.

| Measure         | Reported                            | Measured by                                                                           |
| --------------- | ----------------------------------- | ------------------------------------------------------------------------------------- |
| Agent time      | Weekly per kind, from week 2        | The help desk's handle time with and without a draft, against week 1                  |
| Error rate      | Every morning per kind, from week 3 | The learn loop: the share of a random 10% sample of automatic replies the judge fails |
| Automation rate | Every morning per kind, from week 3 | The `tickets` table: the share of each kind's tickets sent on their own               |

### What we caveat

- **The rate ramps up kind by kind.** How many tickets answer themselves depends on how many
  kinds earn a bar and how fast. It is reported every morning, not promised.
- **The model is wrong sometimes.** The judge stops most bad drafts and the nightly sample
  finds some it missed, but a wrong reply can reach a customer. The error rate is reported,
  and a kind whose error rate passes the line agreed with you goes back to shadow.
- **Refunds need rules.** The only rule written today is the refund policy's 200-dollar
  limit. The 30-day window that counts a customer's refunds together is this design's
  choice, for Finance to confirm. Resends, discounts and exceptions stay with people.
- **The knowledge base needs an owner.** Drafts are only as right as the policies and FAQ
  they cite. Someone on your side keeps them current and accepts golden cases each day.

### What it refuses to do alone

- Send anything in week 1, or send a reply for a kind that hasn't earned its bar.
- Answer a sensitive or multi-issue ticket: it drafts for a person instead.
- Refund above 200 dollars without Finance, refund what the policy check refuses, or refund
  at all while a kind is in shadow.
- Switch a kind on, or lower its bar: that stays a person's switch in the help desk.
- Add a golden case or give a prompt version traffic without a person.
- Resend an order, give a discount or make an exception.

### What you provide

- Access to the help desk: its webhook, an API key for replies, notes and assignment that
  can't change the switch or the bar, and a per-kind switch your support lead controls.
- Read access to the order system, and in week 6 a payment provider key for refunds.
- A baseline from the help desk in week 1: routing time and minutes per ticket by kind.
- An owner for the policies and FAQ, and a person who writes each kind's first golden cases
  in week 2 and accepts new ones each day.
- The members of Finance who approve refunds above 200 dollars, and their sign-in.
- A decision on the 30-day refund window.

## 3. The pitch

**Bottom line:** 3 minutes in 6 parts. It opens with your numbers, ties each part of the
system to a number you already watch, and ends with what we need from you.

### The script

| #   | Part                  | Seconds | What to say                                                                                                                                                                                                                            |
| --- | --------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The problem           | 30      | You get 10,000 tickets a day: about 7 a minute around the clock, 21 to 35 a minute at peaks. Every one waits for a person to read it, route it and write the answer, and the brief asks for a reply within a minute.                   |
| 2   | What it does          | 30      | Triage reads each ticket in seconds and routes it. The resolver drafts the answer from your policies and the order. The judge checks every draft, and a kind replies on its own only once it has earned its confidence bar.            |
| 3   | What it changes       | 30      | Triage cuts routing time, drafts cut agent time per ticket, and the confidence bar holds the error rate down. Each is measured from week 1, 2 and 3, against your own baseline.                                                        |
| 4   | What it will not do   | 30      | It never refunds above 200 dollars without Finance, never sends in week 1, and never switches a kind on by itself. A prompt can't move money: code checks every refund against your policy.                                            |
| 5   | The plan and the cost | 30      | The MVP is 3 features by week 3; golden cases follow in week 4 and refunds in week 6. The models cost about 0.00128 dollars a ticket, about 12.8 dollars a day, and we budget 30 dollars a day.                                        |
| 6   | The ask               | 30      | Give us help desk and order access, a week 1 baseline, an owner for the knowledge base, a person for golden cases and Finance's approvers. In week 3 you see the first kinds replying on their own, with the numbers that earned them. |

6 parts, 180 seconds.

### Capabilities and outcomes

| Capability                 | Business outcome                                          | Measured by                                       |
| -------------------------- | --------------------------------------------------------- | ------------------------------------------------- |
| Triage                     | Routing time                                              | Received to triaged, per ticket                   |
| Drafts                     | Agent time per ticket                                     | Handle time with and without a draft, per kind    |
| Confidence bar             | Error rate of replies sent on their own                   | The nightly 10% sample, per kind                  |
| Policy check and the actor | Refunds within policy, without a person below 200 dollars | `refund_proposals`: every refund and its approver |
| Golden cases from edits    | The automation rate, earned kind by kind                  | Each kind's eval score and its share sent         |

### The numbers, and what they assume

- **Volume:** 10,000 tickets a day over 24 hours is about 7 tickets a minute on average. Peaks
  run 3 to 5 times that, 21 to 35 tickets a minute. Resolve runs at most 50 at once, so a
  peak of 35 a minute, each taking up to a minute, fits, assuming no retries.
- **Model:** every call is on Haiku, `claude-haiku-5-5`, at the prices in `src/lib/providers.ts`.
  No ticket goes to a larger model; one that needs more goes to a person.
- **Mix:** triage marks 20% of tickets as complaints or multi-issue. They take more calls and
  longer prompts, though they are only drafted for a person.
- **Rate limit:** at a peak of 35 tickets a minute and 3.2 calls a ticket on average, that
  is about 112 model calls a minute; the Anthropic account's rate limit must allow it.

| Tickets                  | Share | Model            | Calls | Input tokens a call | Output tokens a call | Cost a ticket   |
| ------------------------ | ----- | ---------------- | ----- | ------------------- | -------------------- | --------------- |
| Common kind              | 80%   | claude-haiku-5-5 | 3     | 2,000               | 300                  | 0.00105 dollars |
| Complaint or multi-issue | 20%   | claude-haiku-5-5 | 4     | 3,000               | 500                  | 0.0022 dollars  |

On average that is about 0.00128 dollars a ticket, or about 12.8 dollars a day at 10,000
tickets. The budget is 30 dollars a day, about 2.3 times the estimate. The margin pays for the judge's 10% sample in the
learn loop (1,000 calls, about 0.0004 dollars each), retries (a retried step pays again),
cache writes (a quarter more than input the first time a prompt is cached) and a day whose
mix is heavier than 80 to 20. The calls a ticket are an average: a resolver that needs more
steps costs more. The agents' limits cap one ticket, not the day, so the guard on the day is
the hourly watch, which tells ops when a day's spend passes the budget (`ALERT_DAILY_DOLLARS` set to 30).

### Questions to expect

**Why not 80% automated from day one?** Because a kind only sends once its eval score earns
it. Sending 80% on day one would mean sending replies the judge would fail. The rate is
reported every morning, kind by kind.

**What if the model gets it wrong?** The judge checks every draft before it sends, and the
nightly sample grades a 10% sample of automatic replies afterwards. A kind whose error rate passes the line agreed with you goes back to
shadow, and its tickets go back to people.

**Can it give money away?** Alone, only up to 200 dollars, only within the refund policy,
and only for a kind that is on. Code checks every refund, not a prompt; above 200 dollars,
only with Finance's approval.

**What does it cost if volume doubles?** The model cost grows with the tickets: about 25.6
dollars at 20,000 a day, still under the budget of 30 dollars a day at today's mix. But peaks
would reach 42 to 70 tickets a minute, past the 50 at once: that limit and the Anthropic rate
limit must rise with the volume, or peak tickets wait in the queue past the minute.

**Why keep the help desk?** Your agents' history, macros and habits are there, and a kind can
be paused there with one switch.

**Why not a bigger model?** The small model answers within the minute at about a twentieth
of the next model up's price per call. A ticket it can't handle goes to a person, not to a more
expensive model.

**What do you need from us, and when?** Help desk and order access and a baseline in week 1,
an owner for the knowledge base and a person for golden cases from week 2, and Finance's
approvers and a payment provider key by week 6.
