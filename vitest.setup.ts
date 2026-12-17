import { readFile } from "node:fs/promises";

import type { PGliteOptions } from "@electric-sql/pglite";
import { inject, vi } from "vitest";

// `server-only` throws unless imported from a React Server Component bundle. Unit tests
// run in plain Node, which is a server, so treat it as the no-op it is there.
vi.mock("server-only", () => ({}));

// An in-memory database starts from the empty database vitest.global-setup.ts saved,
// instead of running initdb (about 2 seconds a file with every file running at once).
// It is still a fresh database for each file, and src/lib/db.ts still creates the
// schema on it. The file is read only by test files that open a database.
vi.mock("@electric-sql/pglite", async (importOriginal) => {
  const pglite = await importOriginal<typeof import("@electric-sql/pglite")>();
  const empty = new Blob([await readFile(inject("emptyDatabase"))]);

  class PGlite extends pglite.PGlite {
    constructor(dataDir?: string, options?: PGliteOptions) {
      super(
        dataDir,
        dataDir === "memory://" ? { ...options, loadDataDir: empty } : options,
      );
    }
  }
  return { ...pglite, PGlite };
});
