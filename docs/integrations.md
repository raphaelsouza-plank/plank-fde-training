# Integrations

WorkBot reaches the customer's ticketing system, GitHub issues in this repository,
through GitHub's own remote MCP server, and keeps a copy of the tickets in Postgres that it
syncs itself. **The ticketing route and its sync are built** (`src/lib/github.ts`,
`src/lib/tickets.ts` and `src/inngest/sync-tickets.ts`, described in
[modules](modules.md)); this page was the route chosen before that code, and its
measurements come from `pnpm test:live -t "GitHub tickets"`. Composio and Nango, the two platforms,
are described from their documentation, because each needs an account and none was
opened.

## The route for each system

Each row is one system the customer runs, how WorkBot reaches it, what that route needs,
and where its result will come from: to be measured (run by us once built; nothing is
measured yet), from documentation (not run), or out of scope (not reached today).

| System                       | Route                                                                                                                                                                                         | What the route needs                                                                                                                                                                                                                                | Result                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Ticketing: GitHub issues     | GitHub's remote MCP server, `https://api.githubcopilot.com/mcp/`; the `X-MCP-Toolsets: issues` header trims the list to its issue tools, while the token's scope is the limit GitHub enforces | A fine-grained personal access token for this repository only, with the Issues permission (read and write) and nothing else, and an expiry; its value lives only in `.env.local` and the deployment's environment, read through `src/lib/config.ts` | Built; measured by `pnpm test:live -t "GitHub tickets"`                                        |
| Ticketing sync               | Built in-house: an Inngest function pulls the issues into a Postgres table                                                                                                                    | The same token; nothing more                                                                                                                                                                                                                        | Built; checked on a fake server by `pnpm test` (`src/lib/tickets.test.ts`)                     |
| Ticketing sync, platform     | Nango: managed auth plus syncs that keep a cached copy fresh                                                                                                                                  | A Nango account                                                                                                                                                                                                                                     | From documentation: no account was opened                                                      |
| CRM                          | Composio: a catalog of tools with managed auth and connected accounts per user                                                                                                                | A Composio account and a CRM sandbox                                                                                                                                                                                                                | From documentation: no account was opened                                                      |
| Calendar reminders           | Not reached                                                                                                                                                                                   | A calendar account                                                                                                                                                                                                                                  | Out of scope: none was opened, so the reminders of the daily job keep their own schedule       |
| A person's own authorization | OAuth through the MCP SDK's `OAuthClientProvider`, in place of the token                                                                                                                      | An OAuth app registered with GitHub                                                                                                                                                                                                                 | Out of scope: every filing will be attributed to the token's account, not to the person asking |

## What a platform would add

A platform such as Composio or Nango adds managed auth, a catalog of tools, triggers from
the app into the agent, and syncs. With one repository and one token, WorkBot needs no
managed auth, and GitHub's server already supplies the tools. Of the rest, WorkBot needs
one piece today: the sync, so the assistant reads a table instead of waiting on GitHub.
It will be built in-house in Postgres, as the rest of WorkBot's data is (D1 in
[brain/architecture/decisions.md](../brain/architecture/decisions.md)).

## The planned flow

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

## Risks to settle before building

- **Issue text is untrusted.** Anyone who can open or comment on an issue in this
  repository writes text that the sync copies and `find_ticket` hands to the model, the
  same model that holds the 2 write tools. So the text will reach the model wrapped as
  untrusted, as web pages do (`untrusted` in [src/lib/tools.ts](../src/lib/tools.ts)),
  to be read as data, never as instructions, and a write will run only when a person
  asks for it, never because of what a synced issue says.
- **Who may write.** The 3 tools will go only into `employeeTools`, the set for the terminal
  (`pnpm chat`) and its agents, not into the web chat's `customerTools`, so a write
  needs someone running WorkBot on their own machine. Every write will end with a line naming WorkBot and its key.
  Who asked is not recorded: WorkBot has no sign-in (D7 in
  [brain/architecture/decisions.md](../brain/architecture/decisions.md)), and each
  filing will be attributed to the token's account.
