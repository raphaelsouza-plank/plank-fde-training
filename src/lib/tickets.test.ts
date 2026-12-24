import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { fakeGitHub } from "./fixtures/fake-github";
import { withMcp } from "./mcp";
import {
  findTickets,
  lastSync,
  listTickets,
  once,
  pullTickets,
} from "./tickets";

// The unit project runs against an in-memory database; every test starts empty.
beforeEach(async () => {
  await query("DELETE FROM tickets");
  await query("DELETE FROM syncs");
  await query("DELETE FROM filings");
});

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
    const tickets = await listTickets(github.repo);
    expect(tickets).toHaveLength(3);
    expect(tickets.find((t) => t.number === 1)).toMatchObject({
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
    const closed = (await listTickets(github.repo)).find((t) => t.number === 1);
    expect(closed?.state).toBe("closed");
    expect(await listTickets(github.repo)).toHaveLength(3);
  });

  it("records the time of a pull that brings nothing new", async () => {
    const github = fakeGitHub();
    expect(await pull(github)).toBe(0);
    const sync = await lastSync(github.repo);
    expect(sync?.count).toBe(0);
    expect(sync?.pulled_at).toBeInstanceOf(Date);
  });
});

describe("findTickets", () => {
  it("finds tickets holding every word, case ignored, and nothing for a miss", async () => {
    const github = fakeGitHub();
    github.add({ title: "Printer jams on floor 2", body: "Paper tray" });
    github.add({ title: "Printer toner is low" });
    await pull(github);

    expect(
      (await findTickets(github.repo, "printer PAPER")).map((t) => t.number),
    ).toEqual([1]);
    expect(await findTickets(github.repo, "projector")).toEqual([]);
    // A NUL byte, which Postgres text refuses, neither fails the search nor the pull.
    expect(await findTickets(github.repo, "printer\u0000")).toHaveLength(2);
    github.add({ title: "Nul\u0000 in the title", body: "and\u0000 the body" });
    expect(await pull(github)).toBeGreaterThan(0);
    expect(
      (await findTickets(github.repo, "Nul in")).map((t) => t.body),
    ).toEqual(["and the body"]);
    // LIKE's wildcards are matched as themselves.
    expect(await findTickets(github.repo, "%")).toEqual([]);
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

describe("the copy of one repository", () => {
  it("pulls, lists and finds only the configured repository's issues", async () => {
    const github = fakeGitHub();
    github.add({ title: "Printer jams on floor 2" });
    // A row from a repository WorkBot was set up for before, updated later.
    await query(
      `INSERT INTO tickets (id, source, number, title, body, state, assignee, labels, link, updated_at)
       VALUES ('old/repo#1', 'github', 1, 'Printer is old', '', 'open', null, '[]', 'https://github.com/old/repo/issues/1', now() + interval '1 day')`,
    );

    expect(await pull(github)).toBe(1);

    expect(sinces(github)).toEqual([undefined]);
    expect((await listTickets(github.repo)).map((t) => t.title)).toEqual([
      "Printer jams on floor 2",
    ]);
    expect(
      (await findTickets(github.repo, "printer")).map((t) => t.title),
    ).toEqual(["Printer jams on floor 2"]);
  });
});
