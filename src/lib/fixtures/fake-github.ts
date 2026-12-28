import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { connectMcp, type Mcp } from "../mcp";

/**
 * A fake of GitHub's MCP server for tests, in memory: list_issues (paged by `pageSize`,
 * with `since` inclusive, a `state` filter and an `after` cursor, as GitHub's is), issue_write (create),
 * add_issue_comment and issue_read's get and get_comments, answering in GitHub's shapes
 * (list_issues' labels as names, get's as objects). Each
 * connection gets a server of its own over the same issues. `fault` makes the next call
 * to a tool fail before it writes, or after (a write whose answer never arrived).
 */

export type FakeIssue = {
  number: number;
  title: string;
  body: string;
  state: "OPEN" | "CLOSED";
  updated_at: string;
  labels: string[];
  assignees: string[];
  comments: { body: string; html_url: string }[];
};

const REPO = { owner: "acme", repo: "tickets" };

export function fakeGitHub({ pageSize = 2 } = {}) {
  const issues: FakeIssue[] = [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const faults = new Map<string, "before" | "after">();
  // Starts now, so an issue it makes is newer than any claim a test makes.
  let clock = Date.now();
  // Numbers never come back, even after an issue is removed, as GitHub's don't.
  let next = 0;
  const tick = () => new Date((clock += 60_000)).toISOString();
  const link = (number: number) =>
    `https://github.com/${REPO.owner}/${REPO.repo}/issues/${number}`;

  const text = (value: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  });
  const failure = (message: string) => ({
    content: [{ type: "text" as const, text: message }],
    isError: true,
  });
  /** Runs a write, failing first or after it as the tool's fault says. */
  const write = (name: string, make: () => unknown) => {
    const fault = faults.get(name);
    faults.delete(name);
    if (fault === "before") return failure("502 Bad Gateway");
    const made = make();
    return fault === "after" ? failure("the connection was reset") : text(made);
  };

  function add(issue: Partial<FakeIssue> & { title: string }): FakeIssue {
    const made: FakeIssue = {
      number: (next += 1),
      body: "",
      state: "OPEN",
      labels: [],
      assignees: [],
      comments: [],
      updated_at: tick(),
      ...issue,
    };
    issues.push(made);
    return made;
  }

  function server(): McpServer {
    const server = new McpServer({ name: "fake-github", version: "1.0.0" });
    const repoArgs = { owner: z.string(), repo: z.string() };
    server.registerTool(
      "list_issues",
      {
        inputSchema: {
          ...repoArgs,
          orderBy: z.string().optional(),
          direction: z.string().optional(),
          perPage: z.number().optional(),
          since: z.string().optional(),
          state: z.enum(["OPEN", "CLOSED"]).optional(),
          after: z.string().optional(),
        },
      },
      async (args) => {
        calls.push({ name: "list_issues", args });
        const matching = issues
          .filter((issue) => !args.since || issue.updated_at >= args.since)
          .filter((issue) => !args.state || issue.state === args.state)
          .sort((a, b) =>
            args.direction === "DESC"
              ? b.updated_at.localeCompare(a.updated_at)
              : a.updated_at.localeCompare(b.updated_at),
          );
        const start = args.after ? Number(args.after) : 0;
        const page = matching.slice(start, start + pageSize);
        const end = start + page.length;
        return text({
          issues: page.map((issue) => ({
            number: issue.number,
            title: issue.title,
            body: issue.body,
            state: issue.state,
            updated_at: issue.updated_at,
            labels: issue.labels,
            assignees: issue.assignees,
          })),
          pageInfo: {
            hasNextPage: end < matching.length,
            endCursor: String(end),
          },
          totalCount: matching.length,
        });
      },
    );
    server.registerTool(
      "issue_write",
      {
        inputSchema: {
          ...repoArgs,
          method: z.enum(["create"]),
          title: z.string(),
          body: z.string(),
        },
      },
      async (args) => {
        calls.push({ name: "issue_write", args });
        return write("issue_write", () => {
          const issue = add({ title: args.title, body: args.body });
          return { id: String(issue.number), url: link(issue.number) };
        });
      },
    );
    server.registerTool(
      "add_issue_comment",
      {
        inputSchema: {
          ...repoArgs,
          issue_number: z.number(),
          body: z.string(),
        },
      },
      async (args) => {
        calls.push({ name: "add_issue_comment", args });
        const issue = issues.find((i) => i.number === args.issue_number);
        if (!issue) return failure(`404 Not Found: issue ${args.issue_number}`);
        return write("add_issue_comment", () => {
          const url = `${link(issue.number)}#issuecomment-${issue.comments.length + 1}`;
          issue.comments.push({ body: args.body, html_url: url });
          issue.updated_at = tick();
          return { id: String(issue.comments.length), url };
        });
      },
    );
    server.registerTool(
      "issue_read",
      {
        inputSchema: {
          ...repoArgs,
          method: z.enum(["get", "get_comments"]),
          issue_number: z.number(),
          page: z.number().optional(),
          perPage: z.number().optional(),
        },
      },
      async (args) => {
        calls.push({ name: "issue_read", args });
        const issue = issues.find((i) => i.number === args.issue_number);
        if (!issue) return failure(`404 Not Found: issue ${args.issue_number}`);
        if (args.method === "get") {
          if (faults.delete("issue_read")) return failure("502 Bad Gateway");
          return text({
            number: issue.number,
            title: issue.title,
            body: issue.body,
            state: issue.state.toLowerCase(),
            updated_at: issue.updated_at,
            html_url: link(issue.number),
            labels: issue.labels.map((name) => ({ id: 1, name })),
            assignees: issue.assignees.map((login) => ({ login, id: 1 })),
          });
        }
        const perPage = args.perPage ?? 30;
        const start = ((args.page ?? 1) - 1) * perPage;
        return text(issue.comments.slice(start, start + perPage));
      },
    );
    return server;
  }

  async function connect(): Promise<Mcp> {
    const [client, side] = InMemoryTransport.createLinkedPair();
    await server().connect(side);
    return connectMcp(client);
  }

  return {
    repo: REPO,
    issues,
    calls,
    connect,
    add,
    /** Closes an issue, as a change GitHub's next pull brings. */
    close(number: number) {
      const issue = issues.find((i) => i.number === number);
      if (!issue) throw new Error(`no issue ${number}`);
      issue.state = "CLOSED";
      issue.updated_at = tick();
    },
    /** Deletes an issue, as an admin can in GitHub: no pull brings it again. */
    remove(number: number) {
      const at = issues.findIndex((i) => i.number === number);
      if (at < 0) throw new Error(`no issue ${number}`);
      issues.splice(at, 1);
    },
    /** Makes the next call to `tool` fail before it writes, or after. */
    fault(tool: string, when: "before" | "after") {
      faults.set(tool, when);
    },
  };
}
