# WorkBot

WorkBot is Fieldstone Supply's internal assistant and request desk: employees ask it about
the company's policies and file work for another team, by form, chat, voice, email-like
message or document, and admins watch the requests, the documents and the cost. One
Next.js app on Vercel with one Postgres database serves it all
([docs/architecture.md](../../docs/architecture.md)).

## Surfaces and who uses each

| Surface                                                                                      | Who uses it                                        | What it does                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/` and `/policies`                                                                          | Any employee                                       | The landing page, and the policies section of the knowledge base to read ([src/lib/policies.ts](../../src/lib/policies.ts))                                                                                                   |
| `/requests`, `/requests/new`, `/requests/<id>`                                               | Employees who need work from another team          | File a request (title, details, team, priority), from the form or from a document; filter the list; attach a recording and ask about it ([src/lib/request-model.ts](../../src/lib/request-model.ts))                          |
| `/chat`                                                                                      | Anyone, signed in or not                           | Ask about policies and the FAQ, or for a calculation; the assistant searches the documents and names the one it used ([src/lib/chat.ts](../../src/lib/chat.ts))                                                               |
| `/voice`                                                                                     | Employees reporting a problem out loud             | A spoken call: at most 2 questions, then it files the request ([src/lib/voice.ts](../../src/lib/voice.ts))                                                                                                                    |
| `/dashboards`                                                                                | Employees who want a view of the requests          | Ask for a page (a dashboard, a form, a timeline) and watch the model build it from the component catalog ([src/lib/catalog.ts](../../src/lib/catalog.ts))                                                                     |
| `/admin` (overview, inbox, prompts, traces, settings, assistant)                             | Signed-in staff: a viewer reads, an admin changes  | Request counts; the document inbox with Approve and Reject; prompt versions and their traffic split; cost per call; the visitor's remembered facts; the assistant inside the console ([src/app/admin/](../../src/app/admin/)) |
| `/api/requests`, `/api/intake`, `/api/documents`, `/api/voice`, `/api/chat`, `/api/generate` | Integrations with a key (the chat is open)         | The same jobs over HTTP, the paid ones behind an hourly budget per IP ([src/lib/chat-access.ts](../../src/lib/chat-access.ts))                                                                                                |
| `pnpm chat`, `explain`, `eval`, `extract`, `scrape`, `browse`, `video`                       | The developers, on their own machine               | The terminal: the assistant with every knowledge section, investigations, the explainer, the evals and the document and web tools ([AGENTS.md](../../AGENTS.md))                                                              |
| Inngest functions                                                                            | Nobody directly: they run on events and a schedule | Document approval (waits up to 3 days for a reviewer), the 9 o'clock reminders and the hourly watch on failures and spend ([src/inngest/functions.ts](../../src/inngest/functions.ts))                                        |
| `site/`                                                                                      | Visitors outside the company                       | The public site, a separate app ([site/AGENTS.md](../../site/AGENTS.md))                                                                                                                                                      |

The web chat sees only the `faq` and `policies` sections; the terminal sees all 5
([src/lib/knowledge-tools.ts](../../src/lib/knowledge-tools.ts)).

## What WorkBot does not do

- **It doesn't invent a number, act for the company or share one person's details**
  ([src/lib/system-prompt.ts](../../src/lib/system-prompt.ts)): no limit, amount or
  deadline it can't source from a document; no approvals, exceptions or commitments,
  with security incidents sent to Security and HR matters to People; no salary, contact
  details, health or performance passed from one employee to another.
- **It doesn't know who you are in the chat.** Staff sign in with a key for the staff
  pages ([src/lib/auth.ts](../../src/lib/auth.ts)), but the public chat still knows a
  browser by its cookie, and reviewers are team addresses, not people
  ([D7](../architecture/decisions.md#d7-a-cookie-instead-of-sign-in)).
- **It doesn't keep a conversation past 90 days.** The server keeps each chat's messages, each
  marked with the channel it came by, so a turn on another channel is part of the next
  answer; they go 90 days after the last message, or with the memories on "Forget all"
  ([D28](../architecture/decisions.md#d28-one-conversation-on-the-server-whichever-channel-it-came-by),
  reversing [D6](../architecture/decisions.md#d6-conversations-stay-in-the-browser-reversed)).
- **It doesn't send messages.** Reminders, review requests and alerts go to an outbox that
  nothing delivers yet ([src/lib/notify.ts](../../src/lib/notify.ts)).
- **It doesn't keep files it has read** beyond the inbox: a document becomes a record and
  a video becomes notes, and recordings' audio isn't transcribed
  ([src/lib/recordings.ts](../../src/lib/recordings.ts)).
- **It doesn't fall back** when Anthropic is down: every model feature stops
  ([D2](../architecture/decisions.md#d2-one-model-provider-anthropic)).
- **It doesn't read this brain.** The assistant answers from `content/knowledge/` only.
