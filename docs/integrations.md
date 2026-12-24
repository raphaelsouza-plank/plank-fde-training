# Integrations

WorkBot reaches the customer's ticketing system, GitHub issues in this repository,
through GitHub's own remote MCP server, and keeps a copy of the tickets in Postgres that it
syncs itself (D20 in
[brain/architecture/decisions.md](../brain/architecture/decisions.md)). The route and its
sync are built: `src/lib/github.ts`, `src/lib/tickets.ts` and
`src/inngest/sync-tickets.ts`, described in [modules](modules.md). Below, the 3 routes
that could reach it are compared, the one built measured and the 2 platforms, Composio
and Nango, from their documentation, because each needs an account and none was opened.

## The route for each system

Each row is one system the customer runs, how WorkBot reaches it, what that route needs,
and where its result comes from: measured (run by us), from documentation (not run), or
out of scope (not reached today).

| System                       | Route                                                                                                                                                                                         | What the route needs                                                                                                                                                                                                                                | Result                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Ticketing: GitHub issues     | GitHub's remote MCP server, `https://api.githubcopilot.com/mcp/`; the `X-MCP-Toolsets: issues` header trims the list to its issue tools, while the token's scope is the limit GitHub enforces | A fine-grained personal access token for this repository only, with the Issues permission (read and write) and nothing else, and an expiry; its value lives only in `.env.local` and the deployment's environment, read through `src/lib/config.ts` | Built; measured by `pnpm test:live -t "GitHub tickets"`                                        |
| Ticketing sync               | Built in-house: an Inngest function pulls the issues into a Postgres table                                                                                                                    | The same token; nothing more                                                                                                                                                                                                                        | Built; checked on a fake server by `pnpm test` (`src/lib/tickets.test.ts`)                     |
| Ticketing sync, platform     | Nango: managed auth plus syncs that keep a cached copy fresh                                                                                                                                  | A Nango account                                                                                                                                                                                                                                     | From documentation: no account was opened                                                      |
| CRM                          | Composio: a catalog of tools with managed auth and connected accounts per user                                                                                                                | A Composio account and a CRM sandbox                                                                                                                                                                                                                | From documentation: no account was opened                                                      |
| Calendar reminders           | Not reached                                                                                                                                                                                   | A calendar account                                                                                                                                                                                                                                  | Out of scope: none was opened, so the reminders of the daily job keep their own schedule       |
| A person's own authorization | OAuth through the MCP SDK's `OAuthClientProvider`, in place of the token                                                                                                                      | An OAuth app registered with GitHub                                                                                                                                                                                                                 | Out of scope: every filing will be attributed to the token's account, not to the person asking |

## The 3 routes compared

Each entry says where it comes from. **Measured** names what WorkBot ran: the live test
(`pnpm test:live -t "GitHub tickets"`, run twice, filing issues #251 and #253), the
read-only sync of this repository, and one call to GitHub's server with an invalid token
on 2026-12-24. **From documentation** names the page it was read on, on 2026-12-24.
**Unknown** is what neither showed.

| Dimension                        | GitHub's remote MCP server (built)                                                                                                                                                                                                                                                                                                                                                                        | Composio                                                                                                                                                                                                                                                                                             | Nango                                                                                                                                                                                                                                                                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Time to a first call             | **Measured:** a fine-grained token and 2 variables, `GITHUB_TOKEN` and `GITHUB_REPO`, with no new account or dependency (the MCP SDK was already one); `pnpm test:live -t "GitHub tickets"` connected, filed, repeated, commented and repeated in 7.72 seconds, and the invalid-token call was answered in 0.5 seconds                                                                                    | **From documentation:** an account, a `COMPOSIO_API_KEY` from its dashboard, its SDK, and a model key, then a session per user and a Connect Link for each person to sign in; no time is stated ([quickstart](https://docs.composio.dev/quickstart))                                                 | **From documentation:** an account, an integration made in its dashboard, a test connection authorized, then calls with an API key and the connection's id; "see data flow in 2 minutes" ([GitHub page](https://nango.dev/docs/integrations/all/github))                      |
| Per-user auth                    | **Measured:** one token for everyone: #251 and #253 were filed by the token's account, not by the person asking. The 401 names the server's OAuth metadata (`resource_metadata=…/.well-known/oauth-protected-resource/mcp/`), so a person's own sign-in is possible, but not built                                                                                                                        | **From documentation:** "Authentication is always per user": each user id holds its own connected accounts, with Composio's own GitHub OAuth app by default or yours ([authentication](https://docs.composio.dev/docs/authentication))                                                               | **From documentation:** "One connection = one end-user account", with Nango's pre-approved GitHub OAuth app or yours ([auth overview](https://nango.dev/docs/guides/auth/overview.md))                                                                                        |
| Schema control                   | **Measured:** the tools' shapes are GitHub's: the read-only sync found labels come as strings, where our parser had expected objects, and `state` takes only OPEN or CLOSED; we control our own schema only in the `tickets` table and the Zod parser in front of it                                                                                                                                      | **From documentation:** the catalog's tool shapes are Composio's (`GITHUB_CREATE_AN_ISSUE` and the rest); your own tools can use its auth through its proxy ([authentication](https://docs.composio.dev/docs/authentication)). **Unknown:** a way to change a catalog tool's schema                  | **From documentation:** prebuilt tools and syncs that you "extend and customize", and your own tools in TypeScript ([docs](https://nango.dev/docs/)). **Unknown:** how a sync's record model is declared, since that page was not read                                        |
| What breaks when a token expires | **Measured:** an invalid token gets HTTP 401, `www-authenticate: Bearer error="invalid_token"` and "unauthorized: token authentication failed". With no auth provider the MCP SDK throws on it, so a ticket tool answers with that error and the sync's step fails and Inngest retries it; the copy stays as it was and /admin/tickets shows its age. Nothing refreshes a token: a person makes a new one | **From documentation:** "Composio refreshes access tokens automatically before they expire"; when it can't, the connection moves to EXPIRED, the person must reconnect, and a `composio.connected_account.expired` webhook says so ([authentication](https://docs.composio.dev/docs/authentication)) | **From documentation:** Nango "automatically refreshes them as needed", and when credentials break you are notified and the person reconnects ([auth overview](https://nango.dev/docs/guides/auth/overview.md)). **Unknown:** the webhook's name                              |
| Coverage of GitHub issues        | **Measured:** everything the 3 tools need: `list_issues` paging, `since` and closed issues (56 of 56 copied, then 1 on the next pull), `issue_write` to create (and to close, in the live test's cleanup only), `add_issue_comment`, and `issue_read` for comments. **Unknown:** the toolset's tools WorkBot never called                                                                                 | **From documentation:** a GitHub toolkit of about 1,332 tools, issue creation among them, and 46 GitHub triggers ([GitHub toolkit](https://docs.composio.dev/toolkits/github)). **Unknown:** list, comment and close by name (the page was read in part), and any sync                               | **From documentation:** create, get, list and update issues (update closes), add and list comments, search, and a prebuilt `issues` sync with incremental updates ([GitHub page](https://nango.dev/docs/integrations/all/github))                                             |
| Cost                             | **Measured:** nothing to buy: the 2 live runs, the sync and the invalid-token call needed only the token, and no call is priced. **Unknown:** the server's rate limits, and whether it needs a GitHub plan beyond the token's account                                                                                                                                                                     | **From documentation:** free for 10,000 tool calls a month and 5 shared connections; the paid plan is "coming soon" at 18 dollars a seat a month, then 0.001 dollars a call ([pricing](https://composio.dev/pricing))                                                                                | **From documentation:** free for 10 connections and 10,000 tool calls a month, with hard caps; then 50 dollars a month, billed from the first unit: 0.29 dollars a connection a month, 0.001 a tool call, 0.72 a sync compute hour ([pricing](https://www.nango.dev/pricing)) |

## The choice

GitHub's own MCP server, with the sync built in-house, for 3 reasons:

1. **It is the only route measured end to end.** It filed, repeated under one key,
   commented and closed in the live test twice, and synced all 56 issues, with nothing to buy.
2. **What the platforms add, WorkBot doesn't need yet.** Their main gain is a sign-in per
   person with tokens that refresh themselves; WorkBot has one repository, one token and
   no sign-in (D7), so every filing is the token's account either way. Each would add an
   account, a vendor and a bill per connection, and its tool shapes would be its own, as
   GitHub's are.
3. **The copy stays in WorkBot's Postgres** (D1), next to every other row, where the
   assistant's search and /admin/tickets read it, instead of in Nango's cache.

**When to look again:** a second ticketing system (a customer on Jira or Linear), a
person's own sign-in, so a filing carries who asked, or more systems needing syncs than
one in-house job can keep: then a platform's catalog, refresh and syncs pay for their
account.

## What a platform would add

A platform such as Composio or Nango adds managed auth, a catalog of tools, triggers from
the app into the agent, and syncs. With one repository and one token, WorkBot needs no
managed auth, and GitHub's server already supplies the tools. Of the rest, WorkBot needed
one piece: the sync, so the assistant reads a table instead of waiting on GitHub. It is
built in-house in Postgres, as the rest of WorkBot's data is (D1 in
[brain/architecture/decisions.md](../brain/architecture/decisions.md)).

## The flow

The arrows marked **write** are the only ones that change anything in GitHub; each goes
through once per idempotency key.

```mermaid
flowchart LR
  gh[("GitHub issues<br/>this repository")]
  mcp["GitHub's remote MCP server<br/>issues toolset, token"]
  sync["Sync<br/>Inngest, every 15 minutes"]
  table[("tickets table<br/>Postgres")]
  find["find_ticket"]
  file["file_ticket"]
  comment["comment_on_ticket"]

  gh <-->|"read / write"| mcp
  mcp -- "read: issues changed since the last pull" --> sync
  sync -- upsert --> table
  table -- read --> find
  file -- "write, once per idempotency key" --> mcp
  comment -- "write, once per idempotency key" --> mcp
```

## Risks, and how they were settled

- **Issue text is untrusted.** Anyone who can open or comment on an issue in this
  repository writes text that the sync copies and `find_ticket` hands to the model, the
  same model that holds the 2 write tools. So the text reaches the model wrapped as
  untrusted, as web pages do (`untrusted` in [src/lib/untrusted.ts](../src/lib/untrusted.ts)),
  to be read as data, never as instructions, and a real write runs only after the person
  at the terminal answers yes to "Write this? (y/N)".
- **Who may write.** The 3 tools are only in `employeeTools`, the set for the terminal
  (`pnpm chat`), not in the web chat's `customerTools`, so a write needs someone running
  WorkBot on their own machine. Every write ends with a line naming WorkBot and its key.
  Who asked is not recorded: WorkBot has no sign-in (D7 in
  [brain/architecture/decisions.md](../brain/architecture/decisions.md)), and each
  filing is attributed to the token's account.
