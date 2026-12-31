import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { config } from "@/lib/config";
import { query } from "@/lib/db";
import { createRequest } from "@/lib/requests";

import { databaseServer, MAX_ROWS, SAMPLE_ROWS } from "./database";

// In process: a real MCP client talks to the server over a linked in-memory transport,
// and the server queries the unit tests' in-memory database (DATABASE_URL=memory://).

let client: Client;

beforeEach(async () => {
  await query("DELETE FROM requests");

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await databaseServer(query).connect(serverTransport);
  client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
});

afterEach(async () => {
  await client.close();
});

type ToolResult = {
  content: { type: string; text: string }[];
  isError?: boolean;
};

/** Calls a tool and returns its JSON output, failing the test if it reported an error. */
async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({
    name,
    arguments: args,
  })) as ToolResult;
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return JSON.parse(result.content[0]!.text);
}

/** Calls a tool that should fail and returns its error message. */
async function callFailing(name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({
    name,
    arguments: args,
  })) as ToolResult;
  expect(result.isError).toBe(true);
  return result.content[0]!.text;
}

async function seed() {
  for (const team of [
    "design",
    "design",
    "engineering",
    "operations",
  ] as const) {
    await createRequest({ title: `A ${team} request`, team });
  }
}

describe("the database MCP server", () => {
  it("offers the query, schema and describe-table tools and the db://tables resource", async () => {
    const { tools } = await client.listTools();
    const { resources } = await client.listResources();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "describe-table",
      "query",
      "schema",
    ]);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(true);
    expect(resources.map((resource) => resource.uri)).toEqual(["db://tables"]);
  });
});

describe("every tool, after creating a request", () => {
  it("query, schema, describe-table and db://tables all see it", async () => {
    const request = await createRequest({
      title: "Check the MCP server",
      details: "Created by the in-process test.",
      team: "engineering",
      priority: "high",
    });

    const queried = await call("query", {
      sql: "SELECT id, title, team, priority, status FROM requests WHERE id = $1",
      params: [request.id],
    });
    expect(queried.rows).toEqual([
      {
        id: request.id,
        title: "Check the MCP server",
        team: "engineering",
        priority: "high",
        status: "open",
      },
    ]);

    const { tables } = await call("schema");
    expect(
      tables.requests.columns.map((c: { name: string }) => c.name),
    ).toEqual(
      expect.arrayContaining([
        "id",
        "title",
        "details",
        "team",
        "priority",
        "status",
      ]),
    );

    const described = await call("describe-table", { table: "requests" });
    expect(described.rowCount).toBe(1);
    expect(described.sampleRows).toEqual([
      expect.objectContaining({
        id: request.id,
        title: "Check the MCP server",
      }),
    ]);

    const { contents } = await client.readResource({ uri: "db://tables" });
    const [content] = contents;
    if (!content || !("text" in content))
      throw new Error("Expected text contents");
    expect(JSON.parse(content.text).tables).toContain("requests");
  });
});

describe("query", () => {
  it("answers how many requests each team has", async () => {
    await seed();

    const output = await call("query", {
      sql: "SELECT team, count(*)::int AS requests FROM requests GROUP BY team ORDER BY team",
    });

    expect(output).toEqual({
      rows: [
        { team: "design", requests: 2 },
        { team: "engineering", requests: 1 },
        { team: "operations", requests: 1 },
      ],
      rowCount: 3,
      truncated: false,
    });
  });

  it("binds params to $1, $2, …", async () => {
    await seed();

    const output = await call("query", {
      sql: "SELECT title FROM requests WHERE team = $1",
      params: ["engineering"],
    });

    expect(output.rows).toEqual([{ title: "A engineering request" }]);
  });

  it(`returns at most ${MAX_ROWS} rows and says when it cut the rest`, async () => {
    const output = await call("query", {
      sql: "SELECT n FROM generate_series(1, 150) AS n;",
    });

    expect(output.rows).toHaveLength(MAX_ROWS);
    expect(output.rowCount).toBe(MAX_ROWS);
    expect(output.truncated).toBe(true);
  });

  it("allows a trailing comment", async () => {
    const output = await call("query", { sql: "SELECT 1 AS one -- just one" });

    expect(output.rows).toEqual([{ one: 1 }]);
  });

  it.each([
    ["a DELETE", "DELETE FROM requests"],
    ["a second statement", "SELECT 1; DELETE FROM requests"],
    [
      "an UPDATE in a WITH",
      "WITH x AS (UPDATE requests SET status = 'done' RETURNING id) SELECT * FROM x",
    ],
  ])("refuses %s and changes nothing", async (_, sql) => {
    await seed();

    expect(await callFailing("query", { sql })).toMatch(/^The query failed: /);
    expect(
      await query(
        "SELECT count(*)::int AS n FROM requests WHERE status = 'open'",
      ),
    ).toEqual([{ n: 4 }]);
  });

  it("refuses set_config, which could switch the tenant or the role", async () => {
    for (const sql of [
      "SELECT set_config('app.tenant', 'harbor-dental', false)",
      "SELECT pg_catalog.SET_CONFIG('role', 'none', false)",
    ]) {
      expect(await callFailing("query", { sql })).toMatch(
        /set_config.*refused/,
      );
    }
    expect(
      await query(
        "SELECT current_setting('app.tenant') AS tenant, current_user AS role",
      ),
    ).toEqual([{ tenant: config.customer, role: "workbot_app" }]);
  });

  it("reports SQL errors instead of throwing", async () => {
    expect(
      await callFailing("query", { sql: "SELECT * FROM missing_table" }),
    ).toContain("missing_table");
  });
});

describe("schema", () => {
  it("lists each table's columns and constraints", async () => {
    const { tables } = await call("schema");

    expect(Object.keys(tables)).toEqual([
      "cache",
      "cache_reads",
      "channels",
      "chat_notes",
      "chat_prompts",
      "chat_requests",
      "chat_state",
      "chunks",
      "contacts",
      "conversations",
      "credentials",
      "documents",
      "filings",
      "inbox",
      "keys",
      "link_codes",
      "locations",
      "memories",
      "notes",
      "notifications",
      "outbound",
      "prompts",
      "recordings",
      "requests",
      "sessions",
      "sheets",
      "sync_log",
      "syncs",
      "tickets",
      "traces",
      "users",
      "vendors",
    ]);
    expect(tables.requests.columns).toEqual(
      expect.arrayContaining([
        { name: "id", type: "uuid", nullable: false, default: null },
        {
          name: "status",
          type: "text",
          nullable: false,
          default: "'open'::text",
        },
        expect.objectContaining({
          name: "created_at",
          type: "timestamp with time zone",
        }),
      ]),
    );
    expect(tables.requests.constraints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "primary key",
          definition: "PRIMARY KEY (id)",
        }),
      ]),
    );
  });
});

describe("describe-table", () => {
  it(`returns the columns, the row count and ${SAMPLE_ROWS} sample rows`, async () => {
    await seed();
    await seed();

    const output = await call("describe-table", { table: "requests" });

    expect(output.table).toBe("requests");
    expect(output.columns.map((c: { name: string }) => c.name)).toEqual(
      expect.arrayContaining([
        "id",
        "title",
        "team",
        "priority",
        "status",
        "created_at",
      ]),
    );
    expect(output.rowCount).toBe(8);
    expect(output.sampleRows).toHaveLength(SAMPLE_ROWS);
    expect(output.sampleRows[0]).toHaveProperty("title");
  });

  it.each([
    ["an unknown table", "missing"],
    ["SQL in the name", 'requests"; DROP TABLE requests; --'],
  ])("refuses %s and lists the real tables", async (_, table) => {
    expect(await callFailing("describe-table", { table })).toMatch(
      /^Unknown table .*Tables: cache, cache_reads, channels, chat_notes, chat_prompts, chat_requests, chat_state, chunks, contacts, conversations, credentials, documents, filings, inbox, keys, link_codes, locations, memories, notes, notifications, outbound, prompts, recordings, requests, sessions, sheets, sync_log, syncs, tickets, traces, users, vendors\.$/,
    );
    expect(await query("SELECT count(*)::int AS n FROM requests")).toEqual([
      { n: 0 },
    ]);
  });
});

describe("db://tables", () => {
  it("lists the tables as JSON", async () => {
    const { contents } = await client.readResource({ uri: "db://tables" });

    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({
      uri: "db://tables",
      mimeType: "application/json",
    });
    const [content] = contents;
    if (!content || !("text" in content))
      throw new Error("Expected text contents");
    expect(JSON.parse(content.text)).toEqual({
      tables: [
        "cache",
        "cache_reads",
        "channels",
        "chat_notes",
        "chat_prompts",
        "chat_requests",
        "chat_state",
        "chunks",
        "contacts",
        "conversations",
        "credentials",
        "documents",
        "filings",
        "inbox",
        "keys",
        "link_codes",
        "locations",
        "memories",
        "notes",
        "notifications",
        "outbound",
        "prompts",
        "recordings",
        "requests",
        "sessions",
        "sheets",
        "sync_log",
        "syncs",
        "tickets",
        "traces",
        "users",
        "vendors",
      ],
    });
  });
});
