import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import * as db from "./db";
import { isDatabaseReachable } from "./health";

// The first query in a worker starts the in-memory database and creates every table,
// which can take longer than the check's 3 seconds on a busy CI runner: start it first,
// so the test measures a running database, as /api/health does.
beforeAll(async () => {
  await db.query("SELECT 1");
}, 30_000);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isDatabaseReachable", () => {
  it("is true when the database answers SELECT 1", async () => {
    // The unit project's in-memory database is always there.
    expect(await isDatabaseReachable()).toBe(true);
  });

  it("is false, without throwing, when the query fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(db, "query").mockRejectedValue(new Error("connection refused"));

    expect(await isDatabaseReachable()).toBe(false);
  });

  it("is false when the database does not answer in time", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(db, "query").mockReturnValue(new Promise(() => {}));

    expect(await isDatabaseReachable(20)).toBe(false);
  });

  it("logs why on the server", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(db, "query").mockRejectedValue(new Error("connection refused"));

    await isDatabaseReachable();

    expect(log).toHaveBeenCalledWith(
      "Health check: the database is unreachable.",
      expect.objectContaining({ message: "connection refused" }),
    );
  });
});
