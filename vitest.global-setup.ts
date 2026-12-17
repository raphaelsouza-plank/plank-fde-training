import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";
import type { TestProject } from "vitest/node";

// Creates one empty PGlite database (initdb, about half a second of CPU) before the
// unit tests run and saves it to a file. Each test file's in-memory database loads
// from that file instead of running initdb again (see vitest.setup.ts), so every file
// still starts from the same empty database, and the app's schema is still created by
// src/lib/db.ts when the file opens it.

declare module "vitest" {
  export interface ProvidedContext {
    emptyDatabase: string;
  }
}

export default async function setup(project: TestProject) {
  const db = new PGlite("memory://");
  // dumpDataDir doesn't wait for the database to start; without this it never settles.
  await db.waitReady;
  const dump = await db.dumpDataDir("none");
  await db.close();

  const dir = await mkdtemp(path.join(tmpdir(), "workbot-unit-"));
  const file = path.join(dir, "empty-database.tar");
  await writeFile(file, Buffer.from(await dump.arrayBuffer()));
  project.provide("emptyDatabase", file);

  return () => rm(dir, { recursive: true, force: true });
}
