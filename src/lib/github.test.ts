import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { fakeGitHub } from "./fixtures/fake-github";
import { configuredTicketTools, githubTools, signature } from "./github";
import { withMcp } from "./mcp";
import { createRequest } from "./requests";
import { listTickets, pullTickets } from "./tickets";
import { actingAs, toolsFor } from "./tools";

beforeEach(async () => {
  await query("DELETE FROM tickets");
  await query("DELETE FROM syncs");
  await query("DELETE FROM filings");
  await query("DELETE FROM requests");
});
afterEach(() => vi.unstubAllEnvs());

/**
 * The 3 ticket tools over a fake GitHub, by name, and what the person was asked before
 * each write; they answer `answer`.
 */
function setUp(answer = true) {
  const github = fakeGitHub();
  const asked: string[] = [];
  const confirm = async (what: string) => (asked.push(what), answer);
  const tools = Object.fromEntries(
    actingAs("employee", githubTools(github.repo, github.connect, confirm)).map(
      (t) => [t.name, t],
    ),
  );
  return { github, tools, asked };
}
const writes = (github: ReturnType<typeof fakeGitHub>, name: string) =>
  github.calls.filter((c) => c.name === name).length;
/** A claim aged past the 5 minutes after which it counts as crashed. */
const age = (key: string) =>
  query(
    `UPDATE filings SET claimed_at = now() - interval '6 minutes' WHERE key = $1`,
    [key],
  );

describe("find_ticket", () => {
  it("answers from the copy, with id, state, team and the rule that set it, title and link, wrapped as untrusted", async () => {
    const { github, tools } = setUp();
    github.add({ title: "Printer jams on floor 2" });
    await withMcp(github.connect, (mcp) => pullTickets(mcp, github.repo));
    github.calls.length = 0;

    const answer = await tools.find_ticket.run({ words: "printer" });

    expect(answer).toMatch(/The copy was last pulled at /);
    expect(answer).toContain("<untrusted-content>");
    expect(answer).toContain(
      "github#1 [open] [team operations, set by rule route-operations] Printer jams on floor 2 (https://github.com/acme/tickets/issues/1)",
    );
    expect(github.calls).toEqual([]);
  });

  it("finds a WorkBot request in the same shape, with the team it came with and no rule", async () => {
    const { tools } = setUp();
    const request = await createRequest({
      title: "Printer toner for floor 3",
      team: "finance",
      priority: "low",
    });

    const answer = await tools.find_ticket.run({ words: "toner" });

    expect(answer).toContain(
      `workbot#${request.id} [open] [team finance] Printer toner for floor 3 (/requests/${request.id})`,
    );
  });

  it("says nothing matched, and that the copy was never pulled", async () => {
    const { tools } = setUp();
    expect(await tools.find_ticket.run({ words: "printer" })).toBe(
      'No ticket matches "printer". GitHub\'s issues have never been pulled into the copy yet.',
    );
  });
});

describe("file_ticket", () => {
  const input = {
    title: "Lights flicker in room 4",
    body: "Since Monday",
    key: "REQ-88",
  };

  it("describes a dry run and files nothing", async () => {
    const { github, tools } = setUp();
    const answer = await tools.file_ticket.run({ ...input, dry_run: true });
    expect(answer).toContain("Dry run: would file");
    expect(github.issues).toEqual([]);
    expect(await query("SELECT * FROM filings")).toEqual([]);
  });

  it("files once per key, ending the body with the key, and returns the first filing again", async () => {
    const { github, tools } = setUp();
    const first = await tools.file_ticket.run(input);
    const again = await tools.file_ticket.run({ ...input, title: "Other" });

    expect(first).toBe(
      "Filed #1 under REQ-88: https://github.com/acme/tickets/issues/1",
    );
    expect(again).toContain("already done under REQ-88 earlier");
    expect(github.issues).toHaveLength(1);
    expect(github.issues[0].body.split("\n").at(-1)).toBe(
      "Filed by WorkBot (REQ-88).",
    );
  });

  it("copies the issue it filed at once, and a later pull of it updates that one row", async () => {
    const { github, tools } = setUp();
    await tools.file_ticket.run({
      ...input,
      title: "Invoice from Lumen is wrong",
    });

    // Delivered: read back with issue_read's get, its labels as objects.
    expect(
      github.calls.filter((c) => c.name === "issue_read").map((c) => c.args),
    ).toMatchObject([{ method: "get", issue_number: 1 }]);
    expect(await listTickets()).toMatchObject([
      {
        id: "github#1",
        key: "1",
        title: "Invoice from Lumen is wrong",
        team: "finance",
        applied: [{ rule: "route-finance", field: "team", to: "finance" }],
      },
    ]);

    // Listed: the next pull brings the same issue, changed, onto the same row.
    github.issues[0]!.labels = ["billing"];
    github.close(1);
    await withMcp(github.connect, (mcp) => pullTickets(mcp, github.repo));
    expect(await listTickets()).toMatchObject([
      { id: "github#1", state: "closed", labels: ["billing"], team: "finance" },
    ]);
  });

  it("never lets the copy of a filing make the next pull skip an older change", async () => {
    const { github, tools } = setUp();
    github.add({ title: "Printer jams on floor 2" });
    await withMcp(github.connect, (mcp) => pullTickets(mcp, github.repo));
    // Closed in GitHub after that pull, then a newer issue filed and copied at once.
    github.close(1);
    await tools.file_ticket.run(input);

    await withMcp(github.connect, (mcp) => pullTickets(mcp, github.repo));

    expect((await listTickets()).find((t) => t.id === "github#1")?.state).toBe(
      "closed",
    );
  });

  it("still reports the filing when the copy can't read it back", async () => {
    const { github, tools } = setUp();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    github.fault("issue_read", "before");

    expect(await tools.file_ticket.run(input)).toMatch(
      /^Filed #1 under REQ-88/,
    );
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("filed #1, but couldn't copy it"),
    );
    expect(await listTickets()).toEqual([]);
    error.mockRestore();
  });

  it("makes one issue when 2 filings with one key run at once", async () => {
    const { github, tools } = setUp();
    const results = await Promise.allSettled([
      tools.file_ticket.run(input),
      tools.file_ticket.run(input),
    ]);
    expect(github.issues).toHaveLength(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected");
    expect(String((refused as PromiseRejectedResult).reason)).toMatch(
      /in flight/,
    );
  });

  it("gives the key back when the write fails before it is made", async () => {
    const { github, tools } = setUp();
    github.fault("issue_write", "before");
    await expect(tools.file_ticket.run(input)).rejects.toThrow(
      "502 Bad Gateway",
    );
    expect(github.issues).toHaveLength(0);
    expect(await tools.file_ticket.run(input)).toMatch(
      /^Filed #1 under REQ-88/,
    );
    expect(github.issues).toHaveLength(1);
  });

  it("finds a filing whose answer was lost instead of filing it again", async () => {
    const { github, tools } = setUp();
    github.fault("issue_write", "after");
    const answer = await tools.file_ticket.run(input);
    expect(answer).toContain("already done under REQ-88 earlier");
    expect(github.issues).toHaveLength(1);
    expect(writes(github, "issue_write")).toBe(1);
  });

  it("refuses a claim in flight, then finds a crashed filing that reached GitHub", async () => {
    const { github, tools } = setUp();
    // A crash after the write reached GitHub: the claim is there, the record is not.
    await query(
      `INSERT INTO filings (kind, key, claim) VALUES ('file', 'REQ-88', 'crashed')`,
    );
    github.add({
      title: input.title,
      body: `Since Monday\n\n${signature("file", "REQ-88")}`,
    });

    await expect(tools.file_ticket.run(input)).rejects.toThrow(/in flight/);
    await age("REQ-88");
    const answer = await tools.file_ticket.run(input);

    expect(answer).toContain("already done under REQ-88 earlier");
    expect(github.issues).toHaveLength(1);
    expect(writes(github, "issue_write")).toBe(0);
  });

  it("never takes an issue that only ends with the signature for WorkBot's filing", async () => {
    const { github, tools } = setUp();
    await query(
      `INSERT INTO filings (kind, key, claim) VALUES ('file', 'REQ-88', 'crashed')`,
    );
    github.add({
      title: "Something else",
      body: `Spoofed\n\n${signature("file", "REQ-88")}`,
    });
    await age("REQ-88");

    expect(await tools.file_ticket.run(input)).toMatch(
      /^Filed #2 under REQ-88/,
    );
    expect(github.issues).toHaveLength(2);
    // The look reads the newest issues first, where a write that just happened is.
    const look = github.calls.find((c) => c.name === "list_issues");
    expect(look?.args.direction).toBe("DESC");
  });

  it("asks the person before filing, and writes nothing when they decline", async () => {
    const { github, tools, asked } = setUp(false);
    expect(await tools.file_ticket.run(input)).toBe(
      "Not written: the person at the terminal declined, so nothing was written under REQ-88.",
    );
    expect(asked).toEqual([
      expect.stringContaining(
        'WorkBot wants to file "Lights flicker in room 4"',
      ),
    ]);
    expect(github.issues).toEqual([]);
    expect(await query("SELECT * FROM filings")).toEqual([]);
  });

  it("files a crashed filing that never reached GitHub, once", async () => {
    const { github, tools } = setUp();
    await query(
      `INSERT INTO filings (kind, key, claim) VALUES ('file', 'REQ-88', 'crashed')`,
    );
    await age("REQ-88");
    expect(await tools.file_ticket.run(input)).toMatch(
      /^Filed #1 under REQ-88/,
    );
    expect(github.issues).toHaveLength(1);
  });

  it("rejects a key that isn't letters, digits, dots, dashes or underscores", async () => {
    const { tools } = setUp();
    await expect(
      tools.file_ticket.run({ ...input, key: "REQ 88)." }),
    ).rejects.toThrow(/a key is 1 to 64/);
  });
});

describe("comment_on_ticket", () => {
  it("comments once per key, even under a key a filing also used", async () => {
    const { github, tools } = setUp();
    await tools.file_ticket.run({
      title: "Lights flicker",
      body: "Room 4",
      key: "REQ-88",
    });
    const input = {
      number: 1,
      text: "An electrician comes Tuesday",
      key: "REQ-88",
    };

    const first = await tools.comment_on_ticket.run(input);
    const again = await tools.comment_on_ticket.run(input);

    expect(first).toBe(
      "Commented on #1 under REQ-88: https://github.com/acme/tickets/issues/1#issuecomment-1",
    );
    expect(again).toContain("already done under REQ-88 earlier");
    expect(github.issues[0].comments).toHaveLength(1);
    expect(github.issues[0].comments[0].body.split("\n").at(-1)).toBe(
      "Comment by WorkBot (REQ-88).",
    );
  });

  it("finds a comment whose answer was lost, and describes a dry run without posting", async () => {
    const { github, tools } = setUp();
    github.add({ title: "Lights flicker" });
    const input = { number: 1, text: "Fixed", key: "REQ-9" };

    expect(
      await tools.comment_on_ticket.run({ ...input, dry_run: true }),
    ).toContain(
      "Dry run: would comment on https://github.com/acme/tickets/issues/1",
    );
    github.fault("add_issue_comment", "after");
    expect(await tools.comment_on_ticket.run(input)).toContain("already done");
    expect(github.issues[0].comments).toHaveLength(1);
  });
});

describe("the ticket tools", () => {
  it("are 3, and none closes, reassigns or deletes a ticket", () => {
    const { tools } = setUp();
    expect(Object.keys(tools)).toEqual([
      "find_ticket",
      "file_ticket",
      "comment_on_ticket",
    ]);
    for (const t of Object.values(tools)) {
      expect(Object.keys(t.input.shape)).not.toContain("state");
      expect(Object.keys(t.input.shape)).not.toContain("assignee");
    }
  });

  it("are offered wherever GITHUB_REPO is set, the writes only to the terminal and an employee", () => {
    const employee = { role: "employee", noteOwner: "dana" } as const;
    const names = () => toolsFor(employee).map((t) => t.name);
    vi.stubEnv("GITHUB_TOKEN", "fake-token");
    vi.stubEnv("GITHUB_REPO", "");
    expect(configuredTicketTools()).toEqual([]);
    expect(names()).not.toContain("find_ticket");

    // No GITHUB_TOKEN is needed to offer them: a write uses the person's own token.
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("GITHUB_REPO", "acme/tickets");
    // With no one to confirm a write, only the search is offered.
    expect(names().filter((n) => n.includes("ticket"))).toEqual([
      "find_ticket",
    ]);
    const withConfirm = toolsFor(employee, async () => true).map((t) => t.name);
    expect(withConfirm).toEqual(
      expect.arrayContaining([
        "find_ticket",
        "file_ticket",
        "comment_on_ticket",
      ]),
    );
    // A viewer may search the tickets, but never write one, even where a write is confirmed.
    const viewer = toolsFor(
      { role: "viewer", noteOwner: "dana" },
      async () => true,
    ).map((t) => t.name);
    expect(viewer).toContain("find_ticket");
    expect(viewer).not.toContain("file_ticket");
    expect(viewer).not.toContain("comment_on_ticket");
    expect(toolsFor(null).map((t) => t.name)).not.toContain("find_ticket");
  });

  it("refuse a write for a viewer inside the run, so a model that calls one anyway writes nothing", async () => {
    const github = fakeGitHub();
    const [, file, comment] = actingAs(
      "viewer",
      githubTools(github.repo, github.connect, async () => true),
    );
    expect(
      await file!.run({ title: "T", body: "B", key: "planted-1" }),
    ).toMatch(/^Refused: file_ticket needs the employee role/);
    expect(
      await comment!.run({ number: 1, text: "Done.", key: "planted-2" }),
    ).toMatch(/^Refused: comment_on_ticket needs the employee role/);
    expect(github.calls).toEqual([]);
  });

  it("refuse a GITHUB_REPO that isn't owner/repo", () => {
    vi.stubEnv("GITHUB_TOKEN", "fake-token");
    vi.stubEnv("GITHUB_REPO", "https://github.com/acme/tickets");
    expect(() => configuredTicketTools()).toThrow(/Expected owner\/repo/);
  });
});
