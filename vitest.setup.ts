import { openAsBlob } from "node:fs";

import type { PGliteOptions } from "@electric-sql/pglite";
import { inject, vi } from "vitest";

// `server-only` throws unless imported from a React Server Component bundle. Unit tests
// run in plain Node, which is a server, so treat it as the no-op it is there.
vi.mock("server-only", () => ({}));

// An in-memory database loads the empty database vitest.global-setup.ts saved, instead
// of running initdb (see there). Only files that import PGlite read it.
vi.mock("@electric-sql/pglite", async (importOriginal) => {
  const pglite = await importOriginal<typeof import("@electric-sql/pglite")>();
  const empty = await openAsBlob(inject("emptyDatabase"));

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
