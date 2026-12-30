import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { applySchema, query } from "./db";
import { asOwner } from "./fixtures/owner";

// The unit project sets DATABASE_URL=memory://, so these run against in-memory PGlite.

/** Every table in the database, with its row count. */
async function rowCounts(): Promise<{ name: string; n: number | undefined }[]> {
  const tables = await query<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1",
  );
  const counts: { name: string; n: number | undefined }[] = [];
  for (const { name } of tables) {
    const [row] = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "${name}"`,
    );
    counts.push({ name, n: row?.n });
  }
  return counts;
}

describe("each test file's database", () => {
  // Counted in beforeAll, which runs before the file's beforeEach empties requests.
  let counts: { name: string; n: number | undefined }[];
  beforeAll(async () => {
    counts = await rowCounts();
  });

  it("is loaded from the empty database saved before the run, not made by initdb", async () => {
    expect(
      await query(
        "SELECT shobj_description(oid, 'pg_database') AS note FROM pg_database WHERE datname = current_database()",
      ),
    ).toEqual([{ note: "saved before the unit tests" }]);
  });

  it("starts with the schema's tables, all empty", () => {
    expect(counts).toContainEqual({ name: "requests", n: 0 });
    expect(counts.every(({ n }) => n === 0)).toBe(true);
  });

  it("is its own: a new database has none of the tables or rows this one has", async () => {
    await query(
      "INSERT INTO requests (id, title, team, priority) VALUES ($1, $2, $3, $4)",
      [crypto.randomUUID(), "Left behind", "engineering", "low"],
    );
    const next = new PGlite("memory://");
    try {
      const tables = await next.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
      );
      expect(tables.rows).toEqual([]);
    } finally {
      await next.close();
    }
  });
});

beforeEach(async () => {
  await query("DELETE FROM requests");
});

describe("query", () => {
  it("uses the in-memory database in tests", () => {
    expect(process.env.DATABASE_URL).toBe("memory://");
  });

  it("returns the rows as objects keyed by column name", async () => {
    const rows = await query("SELECT 1 AS one, 'a' AS letter");

    expect(rows).toEqual([{ one: 1, letter: "a" }]);
  });

  it("returns an empty array when there are no rows", async () => {
    expect(await query("SELECT id FROM requests")).toEqual([]);
  });

  it("binds $1 to $n to the parameters in order", async () => {
    const rows = await query<{ sum: number; name: string }>(
      "SELECT $1::int + $2::int AS sum, $3::text AS name",
      [2, 3, "WorkBot"],
    );

    expect(rows).toEqual([{ sum: 5, name: "WorkBot" }]);
  });

  it("passes parameters as values, never as SQL", async () => {
    const sneaky = "x'); DROP TABLE requests; --";
    const rows = await query<{ value: string }>("SELECT $1::text AS value", [
      sneaky,
    ]);

    expect(rows[0]?.value).toBe(sneaky);
    expect(await query("SELECT count(*)::int AS n FROM requests")).toEqual([
      { n: 0 },
    ]);
  });

  it("runs one statement at a time", async () => {
    await expect(query("SELECT 1; SELECT 2", [])).rejects.toThrow();
  });
});

describe("the schema", () => {
  it("is created when the database opens", async () => {
    const id = crypto.randomUUID();
    await query(
      "INSERT INTO requests (id, title, team, priority) VALUES ($1, $2, $3, $4)",
      [id, "Fix the login page", "engineering", "high"],
    );

    const [row] = await query("SELECT * FROM requests WHERE id = $1", [id]);

    expect(row).toMatchObject({
      id,
      title: "Fix the login page",
      details: "",
      team: "engineering",
      priority: "high",
      status: "open",
    });
    expect(row?.created_at).toBeInstanceOf(Date);
  });

  it("is idempotent: every statement can run again", async () => {
    await asOwner(async () => {
      await applySchema(query);
      await applySchema(query);
    });

    expect(await query("SELECT count(*)::int AS n FROM requests")).toEqual([
      { n: 0 },
    ]);
  });
});
