import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterEach, describe, expect, it } from "vitest";

import { config } from "./config";
import { APP_ROLE, applySchema, pgliteRun, query, type Run } from "./db";
import { asOwner } from "./fixtures/owner";
import { find } from "./knowledge";
import { BASE_SCHEMA } from "./schema";
import { upsertTicket, type NewTicket } from "./unified";

// The app's connection is workbot_app with app.tenant set to this deployment's customer
// (src/lib/db.ts); these tests switch app.tenant on it to stand in for a second
// deployment sharing the database, and switch back after each test.
const HOME = config.customer;
const OTHER = "harbor-dental";

const setTenant = (tenant: string, run: Run = query) =>
  run(`SELECT set_config('app.tenant', $1, false)`, [tenant]);

async function asTenant<T>(tenant: string, work: () => Promise<T>): Promise<T> {
  await setTenant(tenant);
  try {
    return await work();
  } finally {
    await setTenant(HOME);
  }
}

afterEach(() => setTenant(HOME));

const issue = (title: string): NewTicket => ({
  id: "github#42",
  source: "github",
  key: "42",
  title,
  body: "",
  state: "open",
  assignee: null,
  labels: [],
  link: "https://github.com/acme/tickets/issues/42",
  team: null,
  priority: null,
  updated_at: new Date("2026-12-01T00:00:00Z"),
});

const publicTables = async () =>
  (
    await query<{ name: string }>(
      "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
    )
  ).map((row) => row.name);

describe("the app's connection", () => {
  it("queries as workbot_app, for this deployment's customer", async () => {
    expect(
      await query(
        "SELECT current_user AS role, current_setting('app.tenant') AS tenant",
      ),
    ).toEqual([{ role: APP_ROLE, tenant: HOME }]);
  });

  it("stamps every row it writes with the deployment's tenant, in every table", async () => {
    await query(
      "INSERT INTO requests (id, title, team, priority) VALUES ($1, 'Printer', 'operations', 'low')",
      [crypto.randomUUID()],
    );
    expect(await query("SELECT DISTINCT tenant FROM requests")).toEqual([
      { tenant: HOME },
    ]);

    const tables = await publicTables();
    expect(tables).toContain("chunks");
    const columns = await query<{ table: string; nullable: string }>(
      `SELECT table_name AS table, is_nullable AS nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'tenant' ORDER BY 1`,
    );
    expect(columns.map((c) => c.table)).toEqual(tables);
    expect(columns.every((c) => c.nullable === "NO")).toBe(true);
  });
});

describe("two tenants on one database", () => {
  it("read only their own rows, and keep their own copy of the same issue", async () => {
    await upsertTicket(issue("Printer jams on floor 2"));
    await asTenant(OTHER, () => upsertTicket(issue("Chair squeaks")));

    expect(await query("SELECT id, title FROM tickets")).toEqual([
      { id: "github#42", title: "Printer jams on floor 2" },
    ]);
    expect(
      await asTenant(OTHER, () => query("SELECT id, title FROM tickets")),
    ).toEqual([{ id: "github#42", title: "Chair squeaks" }]);
  });

  it("refuse a write that names another tenant, and can't change or delete its rows", async () => {
    await asTenant(OTHER, () =>
      query(
        "INSERT INTO notes (id, title, content) VALUES ($1, 'Theirs', 'x')",
        [crypto.randomUUID()],
      ),
    );

    await expect(
      query(
        "INSERT INTO notes (id, title, content, tenant) VALUES ($1, 'Planted', 'x', $2)",
        [crypto.randomUUID(), OTHER],
      ),
    ).rejects.toThrow(/row-level security/);
    expect(
      await query("UPDATE notes SET title = 'Mine now' RETURNING id"),
    ).toEqual([]);
    expect(await query("DELETE FROM notes RETURNING id")).toEqual([]);
    await query(
      "INSERT INTO notes (id, title, content) VALUES ($1, 'Mine', 'x')",
      [crypto.randomUUID()],
    );
    await expect(
      query("UPDATE notes SET tenant = $1", [OTHER]),
    ).rejects.toThrow(/row-level security/);
    expect(
      await asTenant(OTHER, () => query("SELECT title FROM notes")),
    ).toEqual([{ title: "Theirs" }]);
  });

  it("each keep their own copy of the same key, in every keyed table, entities included", async () => {
    const keys = await query<{ table: string }>(
      `SELECT c.relname AS table FROM pg_index i
       JOIN pg_class c ON c.oid = i.indrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
       WHERE n.nspname = 'public' AND i.indisprimary AND a.attname = 'tenant'
       ORDER BY 1`,
    );
    expect(keys.map((k) => k.table)).toEqual(
      expect.arrayContaining([
        "cache",
        "chat_notes",
        "chat_prompts",
        "chunks",
        "contacts",
        "filings",
        "locations",
        "prompts",
        "syncs",
        "tickets",
        "vendors",
      ]),
    );
    const id = crypto.randomUUID();
    await query("INSERT INTO vendors (id) VALUES ($1)", [id]);
    await asTenant(OTHER, () =>
      query("INSERT INTO vendors (id) VALUES ($1)", [id]),
    );
    expect(await query("SELECT id FROM vendors WHERE id = $1", [id])).toEqual([
      { id },
    ]);
  });

  it("search the knowledge base among their own chunks only", async () => {
    await asTenant(OTHER, () =>
      query(
        `INSERT INTO chunks (id, path, section, title, heading, position, content, document_hash)
         VALUES ('faq/secret.md#0', 'faq/secret.md', 'faq', 'Secret', 'Secret', 0,
                 'The zyzzogeton code is 4471.', 'h')`,
      ),
    );

    const theirs = await asTenant(OTHER, () => find("zyzzogeton", null));
    expect(theirs.results.map((r) => r.path)).toEqual(["faq/secret.md"]);
    const ours = await find("zyzzogeton", null);
    expect(ours.results).toEqual([]);
  });
});

describe("knowledge search without the chunks table", () => {
  it("says pgvector is missing, rather than a bare missing relation", async () => {
    await asOwner(() => query("ALTER TABLE chunks RENAME TO chunks_away"));
    try {
      await expect(find("refund", null)).rejects.toThrow(/no pgvector/);
    } finally {
      await asOwner(() => query("ALTER TABLE chunks_away RENAME TO chunks"));
    }
  });
});

describe("a connection with no tenant", () => {
  for (const [label, set] of [
    ["an empty app.tenant", `SELECT set_config('app.tenant', '', false)`],
    ["app.tenant reset", `RESET app.tenant`],
  ] as const) {
    it(`reads and writes nothing, with ${label}`, async () => {
      await query(
        "INSERT INTO notes (id, title, content) VALUES ($1, 'Ours', 'x')",
        [crypto.randomUUID()],
      );
      await query(set);
      expect(await query("SELECT * FROM notes")).toEqual([]);
      await expect(
        query("INSERT INTO notes (id, title, content) VALUES ($1, 'x', 'x')", [
          crypto.randomUUID(),
        ]),
      ).rejects.toThrow();
      await expect(
        query(
          "INSERT INTO notes (id, title, content, tenant) VALUES ($1, 'x', 'x', '')",
          [crypto.randomUUID()],
        ),
      ).rejects.toThrow(/row-level security/);
    });
  }
});

describe("workbot_app and the policies", () => {
  it("owns no table and bypasses nothing", async () => {
    expect(
      await query(
        "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner = $1",
        [APP_ROLE],
      ),
    ).toEqual([{ n: 0 }]);
    expect(
      await query(
        "SELECT rolsuper, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = $1",
        [APP_ROLE],
      ),
    ).toEqual([{ rolsuper: false, rolbypassrls: false, rolcanlogin: false }]);
    await expect(query("CREATE TABLE mine (id int)")).rejects.toThrow(
      /permission denied/,
    );
  });

  it("are enabled and forced on every table, one policy each", async () => {
    const tables = await publicTables();
    const forced = await query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND c.relrowsecurity AND c.relforcerowsecurity ORDER BY 1`,
    );
    expect(forced.map((r) => r.name)).toEqual(tables);
    const policies = await query<{ name: string; n: number }>(
      `SELECT tablename AS name, count(*)::int AS n FROM pg_policies
       WHERE schemaname = 'public' GROUP BY 1 ORDER BY 1`,
    );
    expect(policies).toEqual(tables.map((name) => ({ name, n: 1 })));
  });
});

describe("the whole schema, on a database of its own", () => {
  async function fresh(): Promise<{ db: PGlite; run: Run }> {
    const db = new PGlite("memory://", { extensions: { vector } });
    const run = pgliteRun(db);
    await setTenant(HOME, run);
    return { db, run };
  }

  it("applies twice, renaming the caller column once, and covers a table added later", async () => {
    const { db, run } = await fresh();
    try {
      // A database from before this change: traces' tenant held the caller.
      for (const statement of BASE_SCHEMA) await run(statement, []);
      await run(
        `INSERT INTO traces (tenant, name, prompt, model, input, output, cached, dollars, ok)
         VALUES ('terminal', 'chat', 'none', 'm', 1, 1, 0, 0, true)`,
        [],
      );
      await run("CREATE TABLE later (id int)", []);

      // Once in one round trip a part, as the app starts; once a statement at a time.
      await applySchema(run, async (script) => {
        await db.exec(script);
      });
      await applySchema(run);

      expect(await run("SELECT caller, tenant FROM traces", [])).toEqual([
        { caller: "terminal", tenant: HOME },
      ]);
      expect(
        await run(
          `SELECT relforcerowsecurity AS forced FROM pg_class WHERE relname = 'later'`,
          [],
        ),
      ).toEqual([{ forced: true }]);
      expect(
        await run(
          `SELECT a.attname AS column FROM pg_index i
           JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
           WHERE i.indrelid = 'tickets'::regclass AND i.indisprimary ORDER BY 1`,
          [],
        ),
      ).toEqual([{ column: "id" }, { column: "tenant" }]);
    } finally {
      await db.close();
    }
  });
});
