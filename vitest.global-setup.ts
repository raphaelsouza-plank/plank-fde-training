import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";
import type { TestProject } from "vitest/node";

// Runs initdb once, before the unit tests, and saves the empty database to a file:
// every test file's in-memory database loads it (vitest.setup.ts) instead of running
// initdb itself, about 2 seconds a file with every file starting at once. Each file
// still gets a database of its own, and src/lib/db.ts still creates the schema on it.
// The comment on the database tells src/lib/db.test.ts that db.ts's database came
// from here, so losing the speed-up fails a test.

declare module "vitest" {
  export interface ProvidedContext {
    emptyDatabase: string;
  }
}

export default async function setup(project: TestProject) {
  const db = new PGlite("memory://");
  await db.exec(
    "COMMENT ON DATABASE postgres IS 'saved before the unit tests'",
  );
  const dump = await db.dumpDataDir("none");
  await db.close();

  const dir = await mkdtemp(path.join(tmpdir(), "workbot-unit-"));
  const file = path.join(dir, "empty-database.tar");
  await writeFile(file, Buffer.from(await dump.arrayBuffer()));
  project.provide("emptyDatabase", file);

  return () => rm(dir, { recursive: true, force: true });
}
