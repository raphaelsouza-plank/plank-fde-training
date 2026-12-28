import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { fakeGitHub } from "./fixtures/fake-github";
import { withMcp } from "./mcp";
import { createRequest } from "./requests";
import {
  applyIssueChange,
  findTickets,
  lastSync,
  listTickets,
  once,
  pullTickets,
  syncSummary,
} from "./tickets";

// The unit project runs against an in-memory database; every test starts empty.
beforeEach(async () => {
  await query("DELETE FROM tickets");
  await query("DELETE FROM syncs");
  await query("DELETE FROM filings");
  await query("DELETE FROM contacts");
  await query("DELETE FROM sync_log");
});

/** The sync log's rows, oldest first, without their time. */
const log = async () =>
  query<{
    kind: string;
    lag_s: number | null;
    missed: number | null;
    gone: number | null;
  }>("SELECT kind, lag_s, missed, gone FROM sync_log ORDER BY time");

/** Pulls the fake's issues once, over a connection of its own. */
const pull = (github: ReturnType<typeof fakeGitHub>) =>
  withMcp(github.connect, (mcp) => pullTickets(mcp, github.repo));

const sinces = (github: ReturnType<typeof fakeGitHub>) =>
  github.calls.filter((c) => c.name === "list_issues").map((c) => c.args.since);

describe("pullTickets", () => {
  it("backfills every issue over 2 pages with no since, in one shape", async () => {
    const github = fakeGitHub({ pageSize: 2 });
    github.add({
      title: "Printer jams on floor 2",
      body: "Every morning",
      labels: ["hardware"],
    });
    github.add({ title: "Login page is slow" });
    github.add({ title: "Lights flicker in room 4" });

    expect(await pull(github)).toBe(3);

    expect(sinces(github)).toEqual([undefined, undefined]);
    const after = github.calls
      .filter((c) => c.name === "list_issues")
      .map((c) => c.args.after);
    expect(after).toEqual([undefined, "2"]);
    const tickets = await listTickets();
    expect(tickets).toHaveLength(3);
    expect(tickets.find((t) => t.key === "1")).toMatchObject({
      title: "Printer jams on floor 2",
      body: "Every morning",
      state: "open",
      labels: ["hardware"],
      link: "https://github.com/acme/tickets/issues/1",
    });
  });

  it("then pulls only what changed since the newest stored update, closures included", async () => {
    const github = fakeGitHub({ pageSize: 2 });
    github.add({ title: "Printer jams on floor 2" });
    github.add({ title: "Login page is slow" });
    const newest = github.add({ title: "Lights flicker in room 4" });
    await pull(github);
    github.calls.length = 0;
    github.close(1);

    // GitHub's since is inclusive: the newest row of the last pull comes again.
    expect(await pull(github)).toBe(2);

    expect(sinces(github)).toEqual([newest.updated_at]);
    const closed = (await listTickets()).find((t) => t.key === "1");
    expect(closed?.state).toBe("closed");
    expect(await listTickets()).toHaveLength(3);
  });

  it("records the time of a pull that brings nothing new", async () => {
    const github = fakeGitHub();
    expect(await pull(github)).toBe(0);
    const sync = await lastSync(github.repo);
    expect(sync?.count).toBe(0);
    expect(sync?.pulled_at).toBeInstanceOf(Date);
  });
});

describe("the sync log", () => {
  it("logs no lag for the backfill, then one per change newer than the cursor, never negative", async () => {
    const github = fakeGitHub();
    github.add({ title: "Printer jams on floor 2" });
    github.add({ title: "Login page is slow" });
    github.add({ title: "Lights flicker in room 4" });
    await pull(github);
    expect(await log()).toEqual([]);

    github.close(1);
    // The closure and, from GitHub's inclusive since, the cursor's own issue again.
    expect(await pull(github)).toBe(2);

    // The fake's clock runs ahead of the database's, so the lag is held at 0.
    expect(await log()).toEqual([
      { kind: "pull", lag_s: 0, missed: null, gone: null },
    ]);
  });

  it("logs no pull lag for a change the webhook already brought", async () => {
    const github = fakeGitHub();
    github.add({ title: "Printer jams on floor 2" });
    await pull(github);
    const edited = github.add({ title: "Login page is slow" });
    // The webhook brings the new issue first, then the pull sees it again.
    await applyIssueChange(github.repo, "opened", {
      ...edited,
      state: "open",
    });

    expect(await pull(github)).toBe(2);

    expect((await log()).map((row) => row.kind)).toEqual(["webhook"]);
  });

  it("refuses a negative lag and a reconcile row with a lag, and keeps whole seconds", async () => {
    await expect(
      query("INSERT INTO sync_log (kind, lag_s) VALUES ('pull', -1)"),
    ).rejects.toThrow();
    await expect(
      query(
        "INSERT INTO sync_log (kind, lag_s, missed, gone) VALUES ('reconcile', 3, 0, 0)",
      ),
    ).rejects.toThrow();
    expect(await log()).toEqual([]);
    await query("INSERT INTO sync_log (kind, lag_s) VALUES ('pull', 1.5)");
    expect((await log()).map((row) => row.lag_s)).toEqual([2]);
  });
});

describe("pullTickets with { full: true }", () => {
  it("pulls open and closed issues by state, counts what the copy missed and drops what's gone", async () => {
    const github = fakeGitHub();
    github.add({ title: "Printer jams on floor 2" });
    github.add({ title: "Login page is slow" });
    github.add({ title: "Lights flicker in room 4" });
    await pull(github);
    const request = await createRequest({
      title: "Order new chairs",
      details: "Six chairs for room 4.",
      team: "operations",
      priority: "low",
    });
    // In GitHub, unseen by the copy: #2 deleted, #3 closed, #4 opened.
    github.remove(2);
    github.close(3);
    github.add({ title: "Projector has no signal" });
    github.calls.length = 0;

    const reconciled = await withMcp(github.connect, (mcp) =>
      pullTickets(mcp, github.repo, { full: true }),
    );

    expect(reconciled).toEqual({ pulled: 3, missed: 2, gone: 1 });
    expect(
      github.calls
        .filter((c) => c.name === "list_issues")
        .map((c) => [c.args.state, c.args.since]),
    ).toEqual([
      ["OPEN", undefined],
      ["CLOSED", undefined],
    ]);
    const ids = (await listTickets()).map((t) => t.id).sort();
    expect(ids).toEqual(
      ["github#1", "github#3", "github#4", `workbot#${request.id}`].sort(),
    );
    expect((await listTickets()).find((t) => t.key === "3")?.state).toBe(
      "closed",
    );
    // Logged as a reconciliation, never as a pull.
    expect(await log()).toEqual([
      { kind: "reconcile", lag_s: null, missed: 2, gone: 1 },
    ]);

    // Right after, the copy matches GitHub.
    expect(
      await withMcp(github.connect, (mcp) =>
        pullTickets(mcp, github.repo, { full: true }),
      ),
    ).toEqual({ pulled: 3, missed: 0, gone: 0 });
  });
});

describe("applyIssueChange", () => {
  const issue = (number: number, title: string, ageSeconds: number) => ({
    number,
    title,
    body: "From the webhook",
    state: "open",
    updated_at: new Date(Date.now() - ageSeconds * 1000).toISOString(),
    labels: [{ name: "hardware" }],
    assignees: [{ login: "octocat" }],
  });
  const repo = { owner: "acme", repo: "tickets" };

  it("replaces the row, keeps the assignee and logs the lag in whole seconds", async () => {
    await applyIssueChange(repo, "opened", issue(7, "Printer jams", 120));
    await applyIssueChange(repo, "edited", issue(7, "Printer jams daily", 90));

    const [ticket] = await listTickets();
    expect(ticket).toMatchObject({
      id: "github#7",
      title: "Printer jams daily",
      labels: ["hardware"],
      assignee: "octocat",
    });
    const [contact] = await query("SELECT id FROM contacts");
    expect(contact?.id).toBe("github#octocat");
    const lags = (await log()).map((row) => [row.kind, row.lag_s]);
    expect(lags).toHaveLength(2);
    for (const [kind, lag] of lags) {
      expect(kind).toBe("webhook");
      expect(Number.isInteger(lag)).toBe(true);
    }
    expect(lags[0]![1]).toBeGreaterThanOrEqual(120);
    expect(lags[1]![1]).toBeGreaterThanOrEqual(90);
    expect(lags[1]![1]).toBeLessThan(120);
  });

  it("drops an older version, logging nothing, and a deletion drops the row", async () => {
    await applyIssueChange(repo, "edited", issue(7, "Newer", 10));
    await applyIssueChange(repo, "edited", issue(7, "Older", 60));
    expect((await listTickets()).map((t) => t.title)).toEqual(["Newer"]);
    expect(await log()).toHaveLength(1);

    await applyIssueChange(repo, "deleted", issue(7, "Newer", 0));
    expect(await listTickets()).toEqual([]);
  });
});

describe("syncSummary", () => {
  it("is the copy's size, the last day's median lags and latest reconciliation", async () => {
    expect(await syncSummary()).toEqual({
      size: 0,
      webhook_lag_s: null,
      pull_lag_s: null,
      reconciled_at: null,
      missed: null,
      gone: null,
    });
    await applyIssueChange({ owner: "acme", repo: "tickets" }, "opened", {
      number: 1,
      title: "Printer jams",
      state: "open",
      updated_at: new Date().toISOString(),
    });
    await query(`INSERT INTO sync_log (kind, lag_s) VALUES
      ('webhook', 2), ('webhook', 4), ('pull', 300), ('pull', 500), ('pull', 700),
      ('pull', 9000)`);
    await query(
      `INSERT INTO sync_log (time, kind, lag_s) VALUES (now() - interval '2 days', 'pull', 1)`,
    );
    await query(`INSERT INTO sync_log (time, kind, missed, gone) VALUES
      (now() - interval '2 hours', 'reconcile', 5, 5), (now() - interval '1 hour', 'reconcile', 1, 2)`);

    const summary = await syncSummary();

    // The webhook's own row is 0 or 1 s: the median of 3 is 2.
    expect(summary).toMatchObject({
      size: 1,
      webhook_lag_s: 2,
      pull_lag_s: 600,
      missed: 1,
      gone: 2,
    });
    expect(summary.reconciled_at).toBeInstanceOf(Date);
  });
});

describe("findTickets", () => {
  it("finds tickets holding every word, case ignored, and nothing for a miss", async () => {
    const github = fakeGitHub();
    github.add({ title: "Printer jams on floor 2", body: "Paper tray" });
    github.add({ title: "Printer toner is low" });
    await pull(github);

    expect((await findTickets("printer PAPER")).map((t) => t.key)).toEqual([
      "1",
    ]);
    expect(await findTickets("projector")).toEqual([]);
    // A NUL byte, which Postgres text refuses, neither fails the search nor the pull.
    expect(await findTickets("printer\u0000")).toHaveLength(2);
    github.add({ title: "Nul\u0000 in the title", body: "and\u0000 the body" });
    expect(await pull(github)).toBeGreaterThan(0);
    expect((await findTickets("Nul in")).map((t) => t.body)).toEqual([
      "and the body",
    ]);
    // LIKE's wildcards are matched as themselves.
    expect(await findTickets("%")).toEqual([]);
  });
});

describe("once", () => {
  const made = { number: 7, link: "https://github.com/acme/tickets/issues/7" };

  it("writes once per kind and key, and returns the record the second time", async () => {
    let writes = 0;
    const write = async () => ((writes += 1), made);
    const nothing = async () => null;
    expect(await once("file", "REQ-1", write, nothing)).toMatchObject({
      status: "made",
    });
    expect(await once("file", "REQ-1", write, nothing)).toEqual({
      ...made,
      status: "repeated",
    });
    expect(writes).toBe(1);
  });

  it("says a claim younger than 5 minutes is in flight, then takes over a stale one after looking", async () => {
    await query(
      `INSERT INTO filings (kind, key, claim) VALUES ('file', 'REQ-2', 'crashed')`,
    );
    const write = async () => made;
    await expect(
      once("file", "REQ-2", write, async () => null),
    ).rejects.toThrow("in flight");

    await query(
      `UPDATE filings SET claimed_at = now() - interval '6 minutes' WHERE key = 'REQ-2'`,
    );
    const looked: Date[] = [];
    const result = await once("file", "REQ-2", write, async (since) => {
      looked.push(since);
      return null;
    });
    expect(result.status).toBe("made");
    expect(looked).toHaveLength(1);
  });

  it("gives the key back when a write fails before anything was made", async () => {
    const failing = async () => {
      throw new Error("502 Bad Gateway");
    };
    await expect(
      once("file", "REQ-3", failing, async () => null),
    ).rejects.toThrow("502");
    expect(await query(`SELECT * FROM filings WHERE key = 'REQ-3'`)).toEqual(
      [],
    );
    expect(
      await once(
        "file",
        "REQ-3",
        async () => made,
        async () => null,
      ),
    ).toMatchObject({
      status: "made",
    });
  });
});

describe("once, with a claim taken over", () => {
  it("never lets a slow writer give back the claim of the caller who took it over", async () => {
    const made = {
      number: 9,
      link: "https://github.com/acme/tickets/issues/9",
    };
    let failA!: () => void;
    // A claims and starts a write that hangs, then fails after B has taken over.
    const a = once(
      "file",
      "REQ-5",
      () =>
        new Promise<never>((_, reject) => {
          failA = () => reject(new Error("timed out"));
        }),
      async () => null,
    );
    await vi.waitFor(() => expect(failA).toBeDefined());
    await query(
      `UPDATE filings SET claimed_at = now() - interval '6 minutes' WHERE key = 'REQ-5'`,
    );
    let finishB!: () => void;
    const b = once(
      "file",
      "REQ-5",
      () => new Promise((resolve) => (finishB = () => resolve(made))),
      async () => null,
    );
    await vi.waitFor(() => expect(finishB).toBeDefined());

    failA();
    await expect(a).rejects.toThrow("timed out");
    // B's claim still stands, so a third caller can't write too.
    await expect(
      once(
        "file",
        "REQ-5",
        async () => made,
        async () => null,
      ),
    ).rejects.toThrow("in flight");
    finishB();
    expect(await b).toMatchObject({ status: "made", number: 9 });
  });
});
