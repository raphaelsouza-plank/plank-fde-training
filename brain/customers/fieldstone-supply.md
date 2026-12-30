# Fieldstone Supply

Fieldstone Supply is the customer WorkBot is built for: the company whose policies, FAQ,
manuals, IT guides and people docs fill `content/knowledge/`, and whose employees file
requests through WorkBot. Its documents call it "the company" or "our company"; the code
reads its name, teams and rules from [content/customers/fieldstone-supply.json](../../content/customers/fieldstone-supply.json),
the one file to edit for another customer. Everything else here
comes from those documents, the code and the tickets, each linked.

## Teams

- **Four delivery teams** build and run the work: engineering, design, product and
  operations. **Five support functions** keep the company running: Finance, People,
  Security, Legal and IT ([how-the-company-is-organised.md](../../content/knowledge/people/how-the-company-is-organised.md)).
- **WorkBot routes requests to six teams:** engineering, design, product, operations,
  finance and support ([content/customers/fieldstone-supply.json](../../content/customers/fieldstone-supply.json)).
  Support takes a customer's complaint or question about an order, a delivery, a bill or
  a service; People, Security, Legal and IT get questions in their Slack channels, not
  requests ([how-the-company-is-organised.md](../../content/knowledge/people/how-the-company-is-organised.md)).
- **The rules route by subject:** an invoice goes to finance, a complaint or a question by
  email to support, anything else to operations (`filing` in [content/customers/fieldstone-supply.json](../../content/customers/fieldstone-supply.json));
  a free-form message is triaged by each team's `files` lines there.
- **Reviewers are team addresses** (`finance-reviewers`, `operations-reviewers`), not
  people, until there is sign-in ([D7](../architecture/decisions.md#d7-a-cookie-instead-of-sign-in)).

## Its documents

- **The knowledge base:** 52 Markdown documents in 5 sections: policies (9), manuals (11),
  it (11), faq (11) and people (10). Each names an owner (finance, people, security, legal,
  operations or it) who keeps it current ([content/knowledge/AGENTS.md](../../content/knowledge/AGENTS.md)).
  Which surface reads which sections is in [WorkBot](../product/workbot.md).
- **What it sends in:** invoices, emails, letters and filled forms, job postings, and
  contracts (Word ones with their tracked changes), read
  into one schema each ([src/lib/document-model.ts](../../src/lib/document-model.ts)), and
  recordings of a problem, read as notes on frames ([src/lib/recordings.ts](../../src/lib/recordings.ts)).
  The 19 documents of the extraction eval are its samples
  ([content/eval/documents/expected.json](../../content/eval/documents/expected.json)).
- **The numbers people ask about most** live in the documents, never in code: support may
  refund up to 200 dollars alone ([refunds.md](../../content/knowledge/policies/refunds.md)),
  25 vacation days a year ([how-many-vacation-days-do-i-get.md](../../content/knowledge/faq/how-many-vacation-days-do-i-get.md)).

## What it asked for

- **Answers from its own documents,** naming the document, never a guessed limit or
  amount, and no commitments on its behalf ([src/lib/system-prompt.ts](../../src/lib/system-prompt.ts)).
- **Requests filed however people find easiest:** the form, an email-like message, a
  voice call, a document or a recording, each landing on `/requests` with a team and a
  priority ([docs/backlog.md](../../docs/backlog.md): Intake Form, API Intake, Voice Line,
  Document Intake, Request Recordings).
- **Doubtful documents checked by a person** before they become requests, with nothing
  lost while waiting (Document Approval, Document Inbox).
- **Spend it can see and cap:** cost per call and per caller, and an alert when a day
  passes 5 dollars (Model Call Tracing, Production Watch and Deploy;
  [src/inngest/watch.ts](../../src/inngest/watch.ts)).
- **Its support tickets answered in its help desk,** 10,000 a day, with refunds above 200
  dollars approved by Finance ([docs/design/brief-a.md](../../docs/design/brief-a.md),
  "The brief, as given"). That is a design and a pitch; none of it is built.

## What it was promised

- **For the support tickets, as pitched in Brief A** ("What we promise"):
  - 95% of tickets triaged and routed within 10 seconds, from week 1.
  - 95% of tickets of a kind in shadow or on have a draft within 60 seconds, from week 2.
  - 100% of replies sent on their own scored at or above their kind's bar.
  - 0 refunds above 200 dollars without a Finance approval.
  - 30 dollars a day of model cost or less at 10,000 tickets.
- **What it will not do alone:** send anything in week 1, refund above 200 dollars
  without Finance, switch a kind on or lower its bar, resend an order, give a discount
  or make an exception.
- **What Fieldstone provides in return:** help desk and order system access, a week 1
  baseline, an owner for the policies and FAQ, a person for the golden cases, Finance's
  approvers, and a decision on the 30-day refund window.
- **Caveated, not promised:** the automation rate, which ramps up kind by kind; a wrong
  reply can still reach a customer, so the error rate is reported every morning.
