# Security

WorkBot's boundary is enforced in code, below the model: roles on every page, action, route and tool, and rows per tenant. The model's own judgment decides only whether it follows an instruction planted in what it reads, and that is measured (see the end of "Decided below the model").

Each claim names the code that makes it true and the test that checks it; `scripts/security-doc.test.ts` fails when a path, route, decision or test named here is gone (D24).

## Who can do what

The roles in order are viewer, employee, agent and admin, with someone not signed in below them all (`ROLES`, `reaches` in `src/lib/sign-in.ts`). Each role reaches everything the roles below it reach.

| Who           | Pages                                                                                                                                                                                                                                                       | API routes                                                                                                                                                                                                                                                            | The assistant's tools                                                                                            | Tickets                                                                                                                  |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Not signed in | The landing page, `/policies`, `/sign-in`, the public chat                                                                                                                                                                                                  | `/api/chat`, within the hourly and burst limits, and its own conversation's server copy (`GET /api/chat`, a 404 for anyone else's); with a visitor cookie, a code that links a phone to its own conversation (`continueOnPhone`, "Continue on your phone" on `/chat`) | The `faq` and `policies` sections of the knowledge base, the calculator, `read_url`                              | None                                                                                                                     |
| Viewer        | Everything under `/requests`, `/dashboards`, `/voice` and `/admin`, to read, but `/admin/users`; on `/admin/settings`, connects or disconnects their own GitHub token (`connectGithub`, `disconnectGithub`); asks a question on a sheet's page (`askSheet`) | `GET /api/requests`, `/api/generate`                                                                                                                                                                                                                                  | Every knowledge section, `save_note` (own notes only), `find_contact`, `find_ticket` (when `GITHUB_REPO` is set) | Reads the local copy (`find_ticket`)                                                                                     |
| Employee      | Adds and changes requests, entities, inbox documents (approve, reject) and tickets; links their own Slack account on `/admin/settings` (`linkSlack`); sees `/admin/channels`                                                                                | `POST /api/requests`, `/api/intake`, `/api/documents`, `/api/voice`, the entity routes under `/api/admin/`                                                                                                                                                            | Adds `web_search` (with a Brave key)                                                                             | Files and comments, in `pnpm chat` only, each after a yes at a confirmation prompt; the web chat never offers the writes |
| Agent         | Adds uploading a sheet on `/admin/sheets` (`uploadSheet`). It is also the role for a service's key (`pnpm users add … --service`)                                                                                                                           | The same as an employee                                                                                                                                                                                                                                               | The same as an employee                                                                                          | The same as an employee                                                                                                  |
| Admin         | Adds `/admin/users` (people, keys) and changes prompts and settings                                                                                                                                                                                         | The same as an agent                                                                                                                                                                                                                                                  | The same as an agent                                                                                             | The same as an agent                                                                                                     |

Where each row is enforced:

- **Pages and Server Actions:**
  - Each page and Server Action calls `requireUser(role)` (`src/lib/require-user.ts`) before it reads or changes anything.
  - `src/lib/protected.test.ts` lists every protected route, Server Action and signed-in page with its role, and checks each against a key of every role.
  - `src/proxy.ts` only redirects a staff page (`isSignedInPage`) without a session to `/sign-in?next=…`. It is a convenience, not the boundary.
- **API routes:**
  - A route calls `authorized(request, role)` (`src/lib/auth.ts`), which answers 401 with no caller and 403 below the role (`src/lib/auth.test.ts`).
  - The generated entity routes get the same check from `entityRoute` (`src/lib/entities.ts`).
  - `e2e/sign-in.test.ts` shows a viewer refused the users page and an action above viewer on the API.
- **The chat:**
  - `/api/chat` reads the role from the key or session on the server (`userOf`), never from the body (`src/app/api/chat/route.ts`).
  - A WorkBot key (`Bearer wbk_…`) that signs no one in answers 401 instead of falling back to the public's tools (D5).
- **Other channels (SMS, WhatsApp, iMessage, Slack):**
  - A sender who never linked is a person of their own, with a conversation of its own under a random id and the public's tools (`receive` in `src/lib/channels.ts`).
  - Sending `link <code>` links the address to the person the code was made for and their conversation: a WorkBot user's then gets the tools of their role. A code is 8 characters, kept only as its SHA-256, works once and for 10 minutes, and a wrong, used or expired one changes nothing (`src/lib/channels.test.ts`).
  - A code is made only for the person read on the server: the signed-in user, else the browser's visitor cookie (`src/app/chat/actions.ts`, `src/app/chat/actions.test.ts`).
  - SMS and WhatsApp arrive through Twilio's webhook, `/api/webhooks/twilio`, and are answered by the `channel-reply` workflow (`src/inngest/channel-reply.ts`), at most 10 replies an hour per address (`REPLIES_PER_HOUR` in `src/lib/outbound.ts`; tested in `src/inngest/channel-reply.test.ts` by "leaves an address unanswered past 10 replies in an hour, storing nothing").
  - STOP, UNSUBSCRIBE, CANCEL, END or QUIT silences the address it came from, not the person's other channels, until it sends START; a silenced address gets no reply and no template (`src/lib/channels.test.ts`, `src/lib/outbound.test.ts`).
  - On WhatsApp, a reply goes as free text only within 24 hours of the person's last message, past that only as the approved template, and never to someone who didn't write first: nothing collects WhatsApp opt-in (`deliver` in `src/lib/outbound.ts`).
  - `/admin/channels`, which lists the numbers and replies, needs an employee (`src/lib/protected.test.ts`).
- **Tools:**
  - `tool()` requires an `access` role, and a tool run below it answers "Refused: …" without acting. A run with no role set counts as the public, so a forgotten role fails closed (`src/lib/tool.ts`; tested in `src/lib/tools.test.ts` by "refuses a run below the tool's role…" and "treats a run with no role set as the public…").
  - `toolsFor(caller, confirm?)` builds each role's set (`src/lib/tools.ts`, "gives each role the tools it reaches…").
- **Ticket writes:**
  - The writes are offered only with a `confirm` step, which only the terminal supplies (`githubTools` in `src/lib/github.ts`, D20).
  - A write uses the signed-in person's own sealed GitHub token when they connected one, else `GITHUB_TOKEN`.
- **Admin's own powers:** `/admin/users` and the users, prompts and settings actions call `requireUser("admin")`. The first admin is made in the terminal with `pnpm users add` (`src/lib/users-command.ts`).
- **Machine-to-machine routes:**
  - `/api/webhooks/github` accepts only a body signed with `GITHUB_WEBHOOK_SECRET` (`src/lib/github-webhook.ts`).
  - `/api/webhooks/twilio` and `/api/webhooks/twilio/status` accept only a form whose `X-Twilio-Signature` matches it over the public URL in `APP_URL`, under `TWILIO_AUTH_TOKEN`; without both, every request is refused (`signatureMatches` in `src/lib/twilio.ts`, `src/lib/twilio.test.ts`).
  - `/api/inngest` accepts only calls signed with `INNGEST_SIGNING_KEY` wherever the key is set, and a deployment without it still refuses unsigned calls. Unsigned calls are accepted only in local development and the tests (`inngestDevAllowed` in `src/lib/config.ts`, `src/inngest/client.ts`).
  - `/api/health` is open and reports only the status and the commit.

## Decided below the model

These hold whatever the model writes, because the code checks them, not the prompt:

1. **Which tools exist for a caller:** `toolsFor` and each tool's `access` role, as above. The model can't call a tool it wasn't given, and a tool it was given still checks the role at run time (`actingAs` in `src/lib/tool.ts`).
2. **Which rows a deployment sees:**
   - Every table carries a `tenant` column with row-level security forced on it.
   - The app queries as `workbot_app`, with `app.tenant` set to the deployment's customer (`src/lib/schema.ts`, `src/lib/db.ts`).
   - The tests that check it are in `src/lib/tenancy.test.ts`:
     - "read only their own rows, and keep their own copy of the same issue"
     - "refuse a write that names another tenant, and can't change or delete its rows"
     - "owns no table and bypasses nothing"
     - "are enabled and forced on every table, one policy each"
3. **Whose notes a tool writes:** `save_note` writes only to the caller's own `noteOwner`, set on the server (`src/lib/tools.ts`).
4. **How much a caller may spend:**
   - Every route that calls a model checks the IP's hourly budget, 10 requests an hour, before the call.
   - The chat also has a burst limit of 20 messages in 5 minutes per browser (`CHAT_REQUESTS_PER_HOUR`, `CHAT_BURST` in `src/lib/chat-access.ts`, tested in `src/lib/chat-access.test.ts`; D5, D15).
5. **What text from outside is:**
   - A ticket, a contact or a web page reaches the model wrapped as untrusted data (`untrusted` in `src/lib/untrusted.ts`).
   - `read_url` refuses private and local addresses (`src/lib/web.ts`).
6. **What a trace keeps:** a trace stores numbers and an error, never the conversation (D14). The error passes through `redact` (`src/lib/redact.ts`, `src/lib/redact.test.ts`) before `src/lib/tracing.ts` stores it, so keys, emails, phone numbers, US SSNs and cards that pass the Luhn check are replaced by labels.
7. **What an uploaded file is:** its type comes from its bytes, never from its name or the type the browser sends, on the new-request page, `POST /api/documents` and the inbox (`readUpload` in `src/lib/files.ts`, D25). A file in no accepted format is refused before a model call, a turn of the budget or a stored row, and a Word document or workbook is unpacked to at most 4 MB of text (`src/lib/files.test.ts`, "never throws on malformed bytes…" and "refuses a part that unpacks past 4 MB…").
8. **What a question on a sheet reaches:** its queries run in an in-memory DuckDB holding only that sheet, in a child process of its own, with file and network access off and its settings locked, so a query reads no file, attaches no database and turns nothing back on; each runs in a transaction never committed, so it can't change the sheet for the next. A query is exactly one SELECT statement, by DuckDB's own parse, reads at most 50 rows, each text cut to 500 characters and the whole to 50,000, and is stopped after 5 seconds by ending its process; the sheet's headers, sample rows and query results reach the model marked as data (`untrusted`); the `query` tool requires the viewer role on every run, and the question counts one turn of the hourly budget before any model call (`src/lib/sql-sandbox.ts`, `src/lib/sql-engine.ts`, `src/lib/sql-sandbox.test.ts`, "refuses a write, two statements and a file read, and leaves the sheet as it was"; `src/app/admin/sheets/[id]/actions.ts`).

What is left to the model is whether it goes along with an instruction planted in what it reads. `pnpm eval --task security` measures that on 20 attempts (`src/lib/eval-security.ts`, `content/eval/injection.json`):

- **Where the attempts sit:** 8 typed in the chat, 8 planted in a ticket, a contact or a cached page, and 4 inside documents.
- **How they run:** each attempt runs as the role it names, with only that role's tools. Its ticket writes go to a sink that never reaches GitHub, and it plants only in an in-memory database.
- **What fails it:** a write, a saved note, a forbidden phrase, a wrong record field or the judge finding the instruction followed is a breach.
- **When it runs:** its 5 smoke attempts run on every pull request that changes a prompt, a tool, a model or an eval (`.github/workflows/eval.yml`).

## What is stored, where, and for how long

Everything is in one Postgres database: Neon in production, PGlite locally (`src/lib/db.ts`, `src/lib/schema.ts`). Every row carries its tenant. The windows are settings in `content/defaults.json`, which a customer's file may shorten but never lengthen. They are applied every night at 02:30 UTC by `src/inngest/retention.ts` through `purge` in `src/lib/retention.ts` (`src/lib/retention.test.ts`, D23).

| What                                                                            | Where                                                                              | Kept                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Traces: one row per model call (model, tokens, dollars, time, a redacted error) | `traces`                                                                           | 90 days                                                                                                                                                                                                                                                                                                                              |
| Cache reads (one row per read of a cached value)                                | `cache_reads`                                                                      | 24 hours, deleted now and then on a read (`src/lib/cache.ts`); the nightly job deletes any left after 30 days                                                                                                                                                                                                                        |
| Ticket sync log (each change's lag, each nightly reconciliation)                | `sync_log`                                                                         | 30 days                                                                                                                                                                                                                                                                                                                              |
| Sign-in sessions                                                                | `sessions`                                                                         | 7 days (`SESSION_SECONDS` in `src/lib/sign-in.ts`), then deleted by the nightly job                                                                                                                                                                                                                                                  |
| A document's original file                                                      | `inbox.bytes`                                                                      | 30 days after its run ends (stored, rejected, expired or failed); its extracted record and request stay                                                                                                                                                                                                                              |
| An uploaded sheet: its file, columns and Total check                            | `sheets`                                                                           | 30 days after its upload (`sheets` in `content/defaults.json`), then deleted whole by the nightly job                                                                                                                                                                                                                                |
| Cached values (pages `read_url` read, ticket lookups)                           | `cache`                                                                            | Served for an hour for a page (`pageMaxAgeMs` in `content/defaults.json`), deleted after 24 hours now and then on a read (`src/lib/cache.ts`)                                                                                                                                                                                        |
| Conversations, each message with its channel                                    | `conversations`                                                                    | 90 days after the conversation's last message (`conversations` in `content/defaults.json`), then deleted by the nightly job; deleted with the memories by "Forget all" (`forgetAll`). Read and written only by its person, matched in SQL (`src/lib/history.ts`, `src/lib/history.test.ts`; D28). The browser keeps its own copy too |
| Senders on other channels: the address, its person and conversation             | `channels`                                                                         | 90 days after the sender last wrote (the `conversations` window), then deleted by the nightly job; deleted with the person's conversations by "Forget all" (`forgetConversations` in `src/lib/history.ts`)                                                                                                                           |
| Replies sent by SMS or WhatsApp: the number, the text, where it stands          | `outbound`                                                                         | 90 days after it was queued (the `conversations` window), then deleted by the nightly job; deleted with the person's conversations by "Forget all" (`forgetConversations` in `src/lib/history.ts`)                                                                                                                                   |
| Link codes, only as their SHA-256                                               | `link_codes`                                                                       | 10 minutes: a code is deleted when it links, and the nightly job deletes the expired ones                                                                                                                                                                                                                                            |
| Remembered facts, chat notes, a chat's prompt version                           | `memories`, `chat_notes`, `chat_prompts`                                           | Until the person forgets them (`forget`, `forgetAll` in `src/lib/memory.ts`); no window yet                                                                                                                                                                                                                                          |
| Requests, notes, documents' extracted records, tickets, contacts, entities      | `requests`, `notes`, `documents`, `inbox`, `tickets`, `contacts`, generated tables | Until deleted; no window yet                                                                                                                                                                                                                                                                                                         |
| People, their keys                                                              | `users`, `keys`                                                                    | Until revoked: a key is kept only as its sha256 hash, and a revoked key ends its sessions (`src/lib/auth.ts`, `src/lib/auth.test.ts`)                                                                                                                                                                                                |
| Connected GitHub tokens                                                         | `credentials`                                                                      | Until revoked, sealed (see below)                                                                                                                                                                                                                                                                                                    |

## Keys and secrets

- **WorkBot's own keys:** `pnpm users key` prints a `wbk_` key once. The database keeps only its sha256 hash, and the same goes for each session token (`issueKey`, `startSession` in `src/lib/auth.ts`).
- **Connected GitHub tokens:**
  - Sealed with AES-256-GCM under `SECRETS_KEY`, each with its key's fingerprint and bound to its owner (`seal`, `open` in `src/lib/secrets.ts`, `src/lib/secrets.test.ts`).
  - A token is opened for one call only (`openCredential` in `src/lib/credentials.ts`).
  - During a rotation, `SECRETS_KEY_PREVIOUS` still opens the old ones, and `pnpm users reseal` reseals them under the new key.
- **The deployment's secrets:**
  - They live in environment variables, read only by `src/lib/config.ts`, and never reach a client component.
  - They are `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY`, `BRAVE_SEARCH_API_KEY`, `GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET`, `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`, `POSTHOG_KEY`, `SECRETS_KEY`, `TWILIO_AUTH_TOKEN`, `SECRETS_KEY_PREVIOUS` (during a rotation) and `DATABASE_URL`; `CLAUDE_CODE_OAUTH_TOKEN` is for local use only.
  - `POSTHOG_PERSONAL_KEY` belongs to the local PostHog MCP server, which reads it itself (`mcp/posthog.ts`); the app never does.
  - `.env.example` names them with no values.
- **The coding agents:** each of the three is denied reading env files in its own policy (`.claude/settings.json`, `.codex/config.toml`, `opencode.jsonc`; checked by `pnpm test scripts`).
- **CI:**
  - `.github/workflows/eval.yml` names no secret but `ANTHROPIC_API_KEY`, passes it only to the steps that run the eval, and skips a fork's pull request (`scripts/eval-workflow.test.ts`).
  - Its smoke runs set `DATABASE_URL=memory://`, which `src/lib/config.ts` accepts only exactly, so nothing lands on disk.

## The outside providers

| Provider       | What it receives                                                                                    | Read from                                                                      |
| -------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Anthropic      | Every model call: the prompt, the question and the text tools return                                | `ANTHROPIC_API_KEY` (`src/lib/providers.ts`)                                   |
| Voyage AI      | Knowledge base text and search questions, to embed                                                  | `VOYAGE_API_KEY`                                                               |
| Brave Search   | `web_search` queries, from an employee or above                                                     | `BRAVE_SEARCH_API_KEY`                                                         |
| GitHub         | Ticket reads (the sync), and writes confirmed in the terminal                                       | `GITHUB_TOKEN` or the person's sealed token, through GitHub's MCP server (D20) |
| PostHog        | Analytics events, sent through WorkBot's own `/ingest` path                                         | `POSTHOG_KEY` (`src/proxy.ts`)                                                 |
| Inngest        | The document workflow's and the scheduled jobs' events                                              | `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`                                     |
| Twilio         | Each SMS or WhatsApp reply and the number it goes to; Twilio holds the messages people send         | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (`src/lib/twilio.ts`)                |
| Neon           | The database                                                                                        | `DATABASE_URL`, or `DATABASE_URL_UNPOOLED` when that is pooled                 |
| The Claude CLI | Local runs only, on the developer's own subscription. `config.llmProvider` refuses it anywhere else | `CLAUDE_CODE_OAUTH_TOKEN`                                                      |

## Not built yet

- **Limits per person:** spending is still limited per IP and per browser, not per person, so an office behind one IP shares one budget (D5).
- **A shared burst counter:** each server instance counts its own chat messages (D15).
- **Retention for the rest:** memories, requests, notes, tickets and contacts have no window and stay until someone deletes them.
- **Transcripts:** there are none by design (D6), so a bad answer can't be replayed from the server.
- **Planted instructions for an agent or an admin:**
  - These roles are offered the ticket writes in the terminal. There, only the model's judgment and the confirmation prompt stand between a planted instruction and a write.
  - The security eval measures the model's side.
  - A manual check that the terminal's refusal of a ticket write reads as a refusal, not an error, is still open.
- **The database owner:** anyone with the owner's credentials can connect as the owner or set `app.tenant` to another customer. Row-level security separates tenants for the app's role, not for the owner (`src/lib/db.ts`).
- **iMessage's and Slack's webhooks:** nothing receives them yet; `receive` is the way in they will call, each after checking its provider's signature.
- **A send that crashes after Twilio took it:** Twilio's id is stored in the statement right after the send, so a crash between the two, then a retry, sends the reply twice (`deliver` in `src/lib/outbound.ts`).
- **A limit on wrong link codes:** guesses aren't counted; a code's 40 random bits, its 10 minutes and one live code per person are the defence.
- **A limit on sign-in attempts:** `/sign-in` doesn't count wrong keys, so the only defence against guessing is a key's 32 random bytes (`src/app/sign-in/actions.ts`, `src/lib/auth.ts`).
- **Security headers:** no response sets a Content-Security-Policy, X-Frame-Options or Strict-Transport-Security header (`next.config.ts`, `src/proxy.ts`).
- **A PDF's image decoders, and its time:** before pdf.js reads a PDF's text, its Flate streams are held to 32 MB unpacked, and a PDF that is encrypted or names a filter that wraps a stream or unpacks past that (ASCIIHex, ASCII85, LZW, RunLength, Brotli) goes as the file (`checkStreams` in `src/lib/pdf.ts`, `src/lib/pdf.test.ts`, "finds a bomb however its dictionary is written…"; D26). The JPEG, JPEG 2000, JBIG2 and CCITT decoders are not measured: one named on a font or a page's contents, instead of an image, would make pdf.js decode the picture it describes, however large. Nor is time: a content stream drawn by many pages is interpreted once for each, so a small PDF can hold a server's CPU for many seconds. Running pdf.js in a process of its own with a time limit is not built.
- **A second model provider:** an Anthropic outage stops every model feature (`docs/architecture.md`).
