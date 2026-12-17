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

**Resolve** (on `ticket/received`, sent by the help desk's webhook; at most 50 at once, which covers a peak of 5 times the average 7 tickets a minute with a minute each). The webhook route reads its secret through `config`, checks the help desk's signature over the raw body in constant time, refuses a body over 64 KB or a delivery older than 5 minutes, and parses the payload with a strict Zod schema, answering 400 to anything else. The event's id is the help desk's ticket and update ids, so a delivery sent twice starts one run.

1. `triage`: the triage call reads the ticket and returns its kind, its language and whether it is sensitive (a complaint, a legal threat, a person's data). Code then reads the kind's switch in the help desk (off, shadow or on) and the ticket's customer: the help desk's authenticated requester, never a name or an email written in the ticket. Sensitive, unknown or off: hand to escalate.
2. `resolve`: the resolver drafts the reply with its tools. Its `lookup_order` reads only the ticket's customer's orders. It may call `propose_refund` once per ticket, which only stores a proposal; a retried step gets the stored proposal back.
3. `judge`: the judge grades the draft against the ticket and the sources it cites, and fails a draft that promises anything but the proposed refund (a resend, a discount, an exception). Under 0.8: hand to escalate, with the draft as an internal note.
4. `check-refund`: when there is a proposal, code checks it against the refund policy (see "Where money is guarded"). There are 3 outcomes:
   - **Within 200 dollars:** go on to `act`.
   - **Above 200 dollars:** hand to escalate for Finance.
   - **Refused** (no such order, another customer's, more than was paid, or nothing to refund): hand to escalate with the reason. The draft, which may promise a refund, is never posted.
5. `act`: in `on` mode only, the actor issues the checked refund through the payment provider. In shadow mode no money moves; the proposal goes into the internal note for a person.
6. `reply`: code posts the reply only when the refund's real outcome matches what the draft says: issued with that amount, or none proposed. Otherwise it hands to escalate. The reply goes out as a public reply in `on` mode, or as an internal note in shadow mode.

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

1. `sample`: it picks the day's tickets that a person edited, reopened or rated badly, plus a random 1% of the rest.
2. `grade`: the judge scores each reply against what the person finally sent.
3. `propose-cases`: low scores become candidate golden cases, with names, emails, addresses and order numbers redacted before anything is written to git.
4. `report`: ops gets the day's numbers by kind in the outbox: automatic share, judge pass rate, escalations, refunds and their dollars, cost.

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

  triage -- "sensitive or switched off" --> handover
  judge -- "under 0.8" --> handover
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
from `ANTHROPIC_MODELS` in `src/lib/providers.ts`). A typical ticket costs about 0.0044 dollars:
triage at about 1,000 tokens in and 200 out, the resolver's 4 steps at about 7,000 in and 500
out each, and the judge at about 3,000 in and 200 out. That makes 32,000 tokens in, about 0.0032
dollars, and 2,400 out, about 0.0012, or about 44 dollars a day at 10,000 tickets, less once the prompt
is cached. The limits cap the worst ticket at about 0.033 dollars per attempt: `runAgent` checks its dollar limit before each step, so it can pass it by one step, and a retried step pays again.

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

| Data                                                    | Where                                               | Why                                                                                                          |
| ------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Tickets, conversations, customer history, macros        | The help desk                                       | The system of record the support team works in; the design reads a ticket by id and writes replies and notes |
| Orders and payments                                     | The order system and the payment provider           | Their owners keep them right; the design reads an order when needed and never copies it                      |
| Ticket state (step, kind, outcome, judge score)         | Postgres, a new `tickets` table (to build)          | So a dashboard and the learn loop read one table, as `/admin/inbox` reads `inbox`                            |
| Refund proposals and decisions                          | Postgres, a new `refund_proposals` table (to build) | The ledger that the policy check, Finance's approval and the idempotency key all hang on                     |
| Policies and FAQ                                        | Git, `content/knowledge`, indexed in `chunks`       | Reviewed like code, already searched by WorkBot's knowledge tools                                            |
| Model calls (tokens, dollars, time, errors; no content) | Postgres, `traces`                                  | Cost and failure alerts, as WorkBot's watch already does                                                     |
| Prompt versions and their traffic split                 | Postgres, `prompts`                                 | A/B tests per version, already built                                                                         |
| Golden cases                                            | Git, `content/eval`                                 | Reviewed by a person before they count, as `content/eval/golden.json` is                                     |

### Technology

WorkBot's stack, with the help desk kept as the channel.

| Need                            | Choice                                                                                                                                                    | Status   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Channel                         | The current help desk: its webhook in, its API for replies, notes and assignment                                                                          | Keep     |
| Queue, steps, retries and waits | Inngest: events, `step.run`, `step.waitForEvent`, `cron`, a concurrency limit per function                                                                | Reuse    |
| Agent loop with budgets         | `runAgent` in `src/lib/agent.ts`                                                                                                                          | Reuse    |
| Single calls with a schema      | `chatModel` in `src/lib/chat.ts`, called with the AI SDK's generateText and Output.object, as `src/lib/eval.ts` grades                                    | Reuse    |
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

| Question          | Brief A's answer                                                              | What it decides                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Task              | Short tickets in a handful of kinds, each answered from a policy and an order | One agent with tools, the resolver. Not a multi-agent system: no ticket needs two specialists                        |
| Latency           | A reply within a minute                                                       | The small model first, a step limit that fits the minute, and a person instead of a bigger model when it doesn't fit |
| Cost              | 10,000 tickets a day                                                          | Haiku throughout, a dollar limit per agent, and the triage call keeps out the tickets that shouldn't be tried at all |
| Human involvement | Refunds above 200 dollars, sensitive tickets, and a reply the judge doubts    | Escalate is a workflow of its own that waits days for a person; the help desk's per-kind switch stays a person's     |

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
