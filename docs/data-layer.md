# The data layer

WorkBot keeps one copy of the customer's records in Postgres: every source's tickets and
contacts in one shape, refreshed by a pull, a webhook and a nightly reconciliation, sorted
by the rules in `content/rules.json`, with the web pages `read_url` reads kept in a cache
that states their age. The decision is D21 in
[brain/architecture/decisions.md](../brain/architecture/decisions.md#d21-one-copy-in-one-shape-kept-fresh-three-ways);
the integration it builds on is D20, compared in [integrations](integrations.md).

Every measured figure below names its run, **R1**, the one reference run so far.
Thresholds and limits are settings, read from the code R1 ran.

## R1, the reference run

- **When:** 2026-12-28, 15:56:24 to 15:56:31 UTC.
- **Code:** commit 3099dfd (main after Keep the Copy Fresh), on `pnpm dev`, with a local
  Postgres whose `tickets`, `sync_log`, `syncs`, `contacts` and `cache_reads` were empty
  before the run.
- **Repository:** `raphaelsouza-plank/plank-fde-training`, the real one `GITHUB_REPO`
  names. At the time it held 58 issues, all closed.
- **Steps, in order:**
  1. **Sync now.** `syncTickets()`, the function the button runs, called from a
     script. The copy was empty, so this was the backfill.
  2. **The signed copy.** One comment was added to issue #260 with `gh`, which moved
     its `updated_at` to 15:56:28. The issue was then read back from GitHub's API and
     sent at once to `POST /api/webhooks/github` as an `edited` issues event, signed
     with `X-Hub-Signature-256`. The same signed body was sent a second time, then once
     more with a wrong signature.
  3. **Reconcile now.** `reconcileTickets()`, the function behind Reconcile now.
  4. **read_url twice.** `https://example.com` was read through the `read_url` tool,
     twice, under a tenant of the run's own (`reference-run`), with no model and no
     Anthropic call.
- **Where the figures come from:** `sync_log`, `syncs`, `tickets`, `contacts` and
  `cache_reads` were queried after the run, and `/admin/tickets` was read in the same
  minute.
- **What it cost:** no Anthropic or Voyage call. It used only GitHub, which is free
  within its rate limit: the 2 pulls went through GitHub's MCP server on
  `GITHUB_TOKEN`, and the comment and the read of the issue through `gh`.
- **Not real in R1:** the webhook secret. `GITHUB_WEBHOOK_SECRET` isn't set in the local
  `.env.local`, so the run gave the server a throwaway secret for its lifetime and
  signed with it. No delivery from GitHub itself reached WorkBot, because a local
  server has no public address for GitHub to call.

## The shape

`src/lib/unified.ts` maps every source to 2 records. `find_ticket` and `find_contact`
read only these.

| Record      | Sources                                                                    | Id                                   | Fields                                                                                   |
| ----------- | -------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------- |
| **Ticket**  | a GitHub issue (`fromIssue`), a WorkBot request                            | `github#<number>`, `workbot#<uuid>`  | key, title, body, state, assignee, labels, link, team, priority, `applied`, `updated_at` |
| **Contact** | a GitHub login (`fromLogin`), the person a document names (`fromDocument`) | `github#<login>`, `document#<email>` | name, email, phone (E.164 when the rules could read it), company, `applied`              |

- **One row per id.** An id carries its source, so a GitHub login and a document's
  sender never merge into one contact.
- **The newest version wins.** `upsertTicket` stores a version only when it is newer
  than the row's `updated_at`, and a version the copy already holds is neither written
  nor logged.
- **The rules run before a row is stored.** What they changed goes in `applied`, each
  change with its rule's id.

**In R1:** the copy held 58 tickets, all `github`, all closed, and 0 `workbot`. Sync now
pulls GitHub only; requests become tickets in the 15-minute job's `requests` step, which
R1 didn't run. `contacts` held 0 rows: none of the 58 issues had an assignee, and R1
read no document.

## The paths into the copy

| Path          | What starts it                                                             | What it writes                                                                                           | R1                                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pull**      | every 15 minutes (`src/inngest/sync.ts`), `ticketsSyncRequested`, Sync now | the issues changed since `syncs.newest`; one `pull` row in `sync_log` per change, except in the backfill | **Sync now:** the backfill, 58 issues in 2,967 ms. No pull lag is logged, by design, so the pull lag on /admin/tickets reads "—"                        |
| **Webhook**   | GitHub's `issues` delivery to `POST /api/webhooks/github`                  | the issue's row (a `deleted` action drops it); one `webhook` row with its lag                            | **Signed copy:** 204 in 38 ms, body 3,908 bytes, lag **0 s**. **Same body again:** 204 in 6 ms, no row (a redelivery). **Wrong signature:** 401 in 5 ms |
| **Reconcile** | every night at 03:00 UTC, Reconcile now                                    | a full pull of the open and the closed issues, gone rows dropped, one `reconcile` row                    | **Reconcile now:** 58 issues in 2,620 ms, **0 missed, 0 gone**                                                                                          |
| **Filing**    | `file_ticket` in `pnpm chat`                                               | the new issue on GitHub, its copy in `tickets`, one `filings` row per key so a retry files nothing twice | not run                                                                                                                                                 |
| **Requests**  | the 15-minute job's `requests` step                                        | every WorkBot request as a `workbot#` ticket, with its team already set                                  | not run                                                                                                                                                 |
| **Documents** | a document saved from the inbox, and the job's `contacts` step             | the person it names as a `document#` contact; an invoice over 5,000 gets the finance flag                | not run                                                                                                                                                 |

- **The webhook's lag in R1 measures our own send.** It ran from the comment (GitHub's
  `updated_at`, 15:56:28) to the row (`sync_log.time`, 15:56:28.830), which is under a
  second. GitHub's own delivery time is not in it.
- **Sync now and Reconcile now took about 3 seconds each** in R1 (2,967 ms and
  2,620 ms). That was for one repository of 58 issues, through GitHub's MCP server.

**/admin/tickets after R1** showed "Tickets 58, Webhook lag 0 s, Pull lag —, Reconciled
at 15:56 UTC: 0 missed, 0 gone. Last pulled Dec 28, 2026, 3:56 PM UTC, bringing 58
issues." Its 58 rows all read "no team".

## The rule table

`content/rules.json`, run by `applyRules` in `src/lib/rules.ts`. A file with a duplicate
id, or a team not in `content/customer.json`, is refused when it loads.

| Id                   | On      | When                                                                                                              | Then                                                                                                       | R1                             |
| -------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `phone-e164`         | contact | always                                                                                                            | the phone becomes E.164 when it has 7 or more digits (10 taken as North American); fewer is left as it was | 0 contacts, nothing to run on  |
| `company-from-email` | contact | no company                                                                                                        | the company is taken from the email's domain                                                               | 0 contacts, nothing to run on  |
| `route-finance`      | ticket  | no team, and the title names an invoice, a payment, pay, a refund, an expense, reimbursement, billing or a budget | team = finance                                                                                             | matched 0 of 58                |
| `route-support`      | ticket  | no team, and the title names a complaint, an order, a delivery, a customer or a return                            | team = support                                                                                             | matched 0 of 58                |
| `route-operations`   | ticket  | no team, and the title names a printer, a laptop, the office, supplies, a vendor, shipping, travel or a contract  | team = operations                                                                                          | matched 0 of 58                |
| `flag-large-invoice` | invoice | the total is over 5,000                                                                                           | flagged for the finance lead, and "flags" joins the review list                                            | no document, nothing to run on |

- **Routing runs in the order of the table,** and the first match sets the team. A
  ticket that arrives with its team set, such as a WorkBot request, is never re-routed.
- **In R1, no rule routed any ticket.** All 58 had an empty `applied` and no team. The
  repository's issues are the course's own development tickets ("Name every terminal
  command…", "Check the golden set's figures…"), not Fieldstone Supply's requests, so
  no title used the words the 3 routing rules look for. R1 says nothing about how often
  the rules route real customer tickets.

## The cache

`cached(key, maxAgeMs, fetch)` in `src/lib/cache.ts`. Values are kept per (tenant, key)
in `cache`, and every read is logged in `cache_reads` with its outcome and the age it
served. `read_url` keeps a page for an hour.

- **A fresh copy** (under an hour old) is served as it is.
- **A stale copy** is served at once, and a fresh one is fetched in the background for
  the next read. A replacement that fails leaves the old value and is logged.
- **The `api` tenant (curl, scripts) and the `unknown` tenant** keep nothing: every read
  is a miss.
- **What the model sees** always starts with "As of HH:MM:" (UTC), and the page is
  wrapped as untrusted.

| Read (R1, tenant `reference-run`) | Outcome | Age served | Time   | Text                             |
| --------------------------------- | ------- | ---------- | ------ | -------------------------------- |
| 1st, `https://example.com`        | miss    | 0 ms       | 130 ms | 425 characters, "As of 15:56: …" |
| 2nd, the same page                | hit     | 2 ms       | 3 ms   | 425 characters, "As of 15:56: …" |

`cacheSummary()` and the Cache card on /admin/tickets, which cover every tenant's reads
in the last 24 hours, showed **2 reads, a hit rate of 50%, a median age of 1 ms** (the
card rounds that to "0 s"), with 1 fresh read, 0 stale and 1 miss. R1 made no stale
read: that needs a copy over an hour old.

## Built and not built

**Built,** on main at 3099dfd, and run in R1 unless marked:

- The one Ticket and Contact shape, with `source#key` ids and the newest version winning.
- The pull every 15 minutes, with Sync now. The backfill is not counted as a pull.
- The signed webhook. It answers 401 without the secret, 204 for a delivery it took,
  and 400 for a body that fails its contract (not sent in R1).
- The nightly reconciliation, with Reconcile now, which logs missed and gone and drops
  the gone rows.
- The 6 rules and their audit in `applied`.
- The read_url cache, with its stated age and its Cache card.
- Filing with one write per key, requests as tickets, and documents as contacts with
  the invoice flag. These are built and tested, but not run in R1.

**Not built,** or not measured:

- **No webhook registered with GitHub.** Nothing in WorkBot registers one, and no
  secret is set locally. A person adds it in the repository's Settings → Webhooks
  (`.env.example` says how) for each deployment that has a public address. Until then,
  changes reach the copy through the pull, every 15 minutes.
- **A delivery from GitHub itself has never been measured.** R1's webhook lag is our
  own send.
- **No pull lag yet.** R1's only pull was the backfill. The first figure comes from the
  next pull that finds a change.
- **No stale read measured,** and no reconciliation that found anything missed or gone.
- **No token refresh.** When `GITHUB_TOKEN` expires, pulls fail and the copy ages until
  a person makes a new one (D20).
- **One repository and one ticketing system.** A second (Jira, Linear) would need its
  own mapper into the Ticket shape and its own sync.
- **The cache serves read_url only.** No other tool or source is cached.
