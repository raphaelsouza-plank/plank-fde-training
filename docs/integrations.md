# Integrations

WorkBot will reach the customer's ticketing system, GitHub issues in this repository,
through GitHub's own remote MCP server, and keep a copy of the tickets in Postgres that it
syncs itself. **None of it is built yet:** this page is the route chosen before any
integration code, and the next ticket builds it. Composio and Nango, the two platforms,
are described from their documentation, because each needs an account and none was
opened.

## The route for each system

Each row is one system the customer runs, how WorkBot reaches it, what that route needs,
and where its result will come from: to be measured (run by us once built; nothing is
measured yet), from documentation (not run), or out of scope (not reached today).

| System                       | Route                                                                                                                                | What the route needs                                                                        | Result                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Ticketing: GitHub issues     | GitHub's remote MCP server, `https://api.githubcopilot.com/mcp/`, narrowed to its issue tools by the `X-MCP-Toolsets: issues` header | A fine-grained personal access token with read and write access to this repository's issues | To be measured: the next ticket builds it                                                      |
| Ticketing sync               | Built in-house: an Inngest function pulls the issues into a Postgres table                                                           | The same token; nothing more                                                                | To be measured, once built                                                                     |
| Ticketing sync, platform     | Nango: managed auth plus syncs that keep a cached copy fresh                                                                         | A Nango account                                                                             | From documentation: no account was opened                                                      |
| CRM                          | Composio: a catalog of tools with managed auth and connected accounts per user                                                       | A Composio account and a CRM sandbox                                                        | From documentation: no account was opened                                                      |
| Calendar reminders           | Not reached                                                                                                                          | A calendar account                                                                          | Out of scope: none was opened, so the reminders of the daily job keep their own schedule       |
| A person's own authorization | OAuth through the MCP SDK's `OAuthClientProvider`, in place of the token                                                             | An OAuth app registered with GitHub                                                         | Out of scope: every filing will be attributed to the token's account, not to the person asking |

## What a platform would add

A platform such as Composio or Nango adds managed auth, a catalog of tools, triggers from
the app into the agent, and syncs. With one repository and one token, WorkBot needs no
managed auth, and GitHub's server already supplies the tools. Of the rest, WorkBot needs
one piece today: the sync, so the assistant reads a table instead of waiting on GitHub.
It will be built in-house in Postgres, as the rest of WorkBot's data is (D1 in
[brain/architecture/decisions.md](../brain/architecture/decisions.md)).

## The planned flow

The sync pulls GitHub's issues into a table that `find_ticket` searches, so a search never
calls GitHub. The 2 writes, `file_ticket` and `comment_on_ticket`, go through GitHub's
MCP server, once per idempotency key. The arrows marked **write** are the only ones that
change anything in GitHub.

```mermaid
flowchart LR
  gh[("GitHub issues<br/>this repository")]
  mcp["GitHub's remote MCP server<br/>issues toolset, token"]
  sync["Sync<br/>Inngest, every 15 minutes"]
  table[("tickets table<br/>Postgres")]
  find["find_ticket"]
  file["file_ticket"]
  comment["comment_on_ticket"]
  agent["WorkBot's assistant"]

  gh -- read --> mcp
  mcp -- "read: list issues since the last pull" --> sync
  sync -- upsert --> table
  table -- read --> find
  find --> agent
  agent --> file
  agent --> comment
  file -- "write, once per idempotency key" --> mcp
  comment -- "write, once per idempotency key" --> mcp
  mcp -- write --> gh
```

The upserts into the tickets table change only WorkBot's own copy; nothing in that path
writes to GitHub.
