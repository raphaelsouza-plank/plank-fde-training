import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { listTickets } from "@/lib/tickets";

import { POST } from "./route";
import { ErrorResponseSchema, MAX_BODY_BYTES } from "./types";

const SECRET = "webhook-test-secret";

beforeEach(async () => {
  vi.stubEnv("GITHUB_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("GITHUB_REPO", "acme/tickets");
  await query("DELETE FROM tickets");
  await query("DELETE FROM sync_log");
});
afterEach(() => vi.unstubAllEnvs());

const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

/** GitHub's issues event, with the fields WorkBot reads and some it ignores. */
function issuesEvent(
  action: string,
  {
    number = 7,
    title = "Printer jams on floor 2",
    state = "open",
    repo = "acme/tickets",
    updated_at = new Date().toISOString(),
  } = {},
) {
  return JSON.stringify({
    action,
    issue: {
      number,
      title,
      body: "Every morning",
      state,
      updated_at,
      labels: [{ id: 1, name: "hardware", color: "fff" }],
      assignees: [{ login: "octocat", id: 1 }],
      html_url: `https://github.com/${repo}/issues/${number}`,
    },
    repository: { full_name: repo, private: true },
    sender: { login: "octocat" },
  });
}

function deliver(
  body: string,
  {
    event = "issues",
    signature = sign(body) as string | null,
  }: { event?: string; signature?: string | null } = {},
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-GitHub-Event": event,
  };
  if (signature !== null) headers["X-Hub-Signature-256"] = signature;
  return POST(
    new Request("http://localhost/api/webhooks/github", {
      method: "POST",
      headers,
      body,
    }),
  );
}

async function expectError(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return ErrorResponseSchema.parse(await response.json());
}

describe("POST /api/webhooks/github", () => {
  it("applies an issues event: opened stores it, edited replaces it, deleted drops it", async () => {
    const opened = await deliver(issuesEvent("opened"));
    expect(opened.status).toBe(204);
    expect(opened.headers.get("Cache-Control")).toBe("no-store");
    expect(await listTickets()).toMatchObject([
      {
        id: "github#7",
        title: "Printer jams on floor 2",
        labels: ["hardware"],
        assignee: "octocat",
        link: "https://github.com/acme/tickets/issues/7",
      },
    ]);

    const later = new Date(Date.now() + 1000).toISOString();
    const closed = issuesEvent("closed", {
      state: "closed",
      updated_at: later,
    });
    expect((await deliver(closed)).status).toBe(204);
    expect((await listTickets())[0]?.state).toBe("closed");

    expect((await deliver(issuesEvent("deleted"))).status).toBe(204);
    expect(await listTickets()).toEqual([]);
  });

  it("matches GITHUB_REPO ignoring case", async () => {
    await deliver(issuesEvent("opened", { repo: "ACME/Tickets" }));
    expect(await listTickets()).toHaveLength(1);
  });

  it("answers 401 and stores nothing without the secret set, even for a signed delivery", async () => {
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "");
    const body = issuesEvent("opened");
    await expectError(await deliver(body, { signature: sign(body, "") }), 401);
    await expectError(await deliver(body), 401);
    expect(await listTickets()).toEqual([]);
  });

  it("answers 401 and stores nothing for a missing, wrong, short or stale signature", async () => {
    const body = issuesEvent("opened");
    await expectError(await deliver(body, { signature: null }), 401);
    await expectError(
      await deliver(body, { signature: sign(body, "another-secret") }),
      401,
    );
    await expectError(await deliver(body, { signature: "sha256=00" }), 401);
    await expectError(
      await deliver(body, { signature: sign(body).replace("sha256", "sha1") }),
      401,
    );
    // Signed, then changed: the signature no longer matches the raw body.
    const tampered = body.replace("Printer", "Pr1nter");
    await expectError(await deliver(tampered, { signature: sign(body) }), 401);
    // An unsigned body that isn't even JSON is still a 401, not a 400.
    await expectError(await deliver("{", { signature: null }), 401);
    expect(await listTickets()).toEqual([]);
  });

  it("answers 204 and changes nothing for another event or another repository", async () => {
    await deliver(issuesEvent("opened"));
    const before = await listTickets();

    const ping = JSON.stringify({ zen: "Keep it logically awesome." });
    expect((await deliver(ping, { event: "ping" })).status).toBe(204);
    const comment = issuesEvent("created", { title: "Not an issue change" });
    expect((await deliver(comment, { event: "issue_comment" })).status).toBe(
      204,
    );
    const other = issuesEvent("edited", {
      repo: "acme/other",
      title: "Another repository's issue 7",
      updated_at: new Date(Date.now() + 5000).toISOString(),
    });
    expect((await deliver(other)).status).toBe(204);
    expect(
      (await deliver(issuesEvent("deleted", { repo: "acme/other" }))).status,
    ).toBe(204);

    expect(await listTickets()).toEqual(before);
  });

  it("answers 204 and changes nothing with GITHUB_REPO unset", async () => {
    vi.stubEnv("GITHUB_REPO", "");
    expect((await deliver(issuesEvent("opened"))).status).toBe(204);
    expect(await listTickets()).toEqual([]);
  });

  it("answers 400 and stores nothing for a signed body that isn't JSON or breaks the contract", async () => {
    const notJson = await expectError(await deliver("{not json"), 400);
    expect(notJson.issues[0]?.code).toBe("invalid_json");

    const noNumber = JSON.stringify({
      action: "opened",
      issue: {
        title: "No number",
        state: "open",
        updated_at: "2026-12-28T10:00:00Z",
      },
      repository: { full_name: "acme/tickets" },
    });
    const broken = await expectError(await deliver(noNumber), 400);
    expect(broken.issues.map((issue) => issue.path)).toContainEqual([
      "issue",
      "number",
    ]);

    const noRepository = JSON.stringify({
      ...JSON.parse(issuesEvent("opened")),
      repository: undefined,
    });
    await expectError(await deliver(noRepository), 400);
    expect(await listTickets()).toEqual([]);
    expect(await query("SELECT * FROM sync_log")).toEqual([]);
  });

  it("answers 401 to a body over 1 MB, which can't be checked, even signed", async () => {
    const body = JSON.stringify({ padding: "x".repeat(MAX_BODY_BYTES) });
    await expectError(await deliver(body), 401);
  });

  it("answers 400 and stores nothing for a signed issue whose updated_at isn't a date", async () => {
    for (const updated_at of ["garbage", "2026-12-28", ""]) {
      const error = await expectError(
        await deliver(issuesEvent("opened", { updated_at })),
        400,
      );
      expect(error.issues.map((issue) => issue.path)).toContainEqual([
        "issue",
        "updated_at",
      ]);
    }
    expect(await listTickets()).toEqual([]);
    expect(await query("SELECT * FROM sync_log")).toEqual([]);
  });

  it("answers 400 and stores nothing for a state that isn't open or closed, or a date over a day ahead", async () => {
    const weird = await expectError(
      await deliver(issuesEvent("opened", { state: "weird" })),
      400,
    );
    expect(weird.issues.map((issue) => issue.path)).toContainEqual([
      "issue",
      "state",
    ]);
    const ahead = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    await expectError(
      await deliver(issuesEvent("opened", { updated_at: ahead })),
      400,
    );
    expect(await listTickets()).toEqual([]);
  });

  it("stores and logs an issue from the year 1, its lag held to the column's range", async () => {
    const old = issuesEvent("opened", { updated_at: "0001-01-01T00:00:00Z" });
    expect((await deliver(old)).status).toBe(204);
    expect(await listTickets()).toHaveLength(1);
    expect(await query("SELECT lag_s FROM sync_log")).toEqual([
      { lag_s: 2_147_483_647 },
    ]);
  });

  it("logs one lag for a delivery GitHub sends twice", async () => {
    const body = issuesEvent("opened");
    expect((await deliver(body)).status).toBe(204);
    expect((await deliver(body)).status).toBe(204);
    expect(await query("SELECT kind FROM sync_log")).toEqual([
      { kind: "webhook" },
    ]);
  });
});
