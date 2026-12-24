/**
 * The ticket tools against GitHub's real MCP server, only by `pnpm test:live` (only this
 * one: `pnpm test:live -t "GitHub tickets"`). It needs GITHUB_TOKEN and GITHUB_REPO in
 * `.env.local` (a fine-grained token with Issues read and write on that one repository)
 * and costs nothing: GitHub's API is free. It writes in the repository: it files one
 * issue, files it again under the same key and gets the first back, comments once (twice
 * under one key), then closes the issue itself (no product tool can), so a run leaves 1
 * closed issue with 1 comment. The key carries the run's time, so every run files anew.
 */
import { afterAll, describe, expect, it } from "vitest";

import { config } from "./config";
import { query } from "./db";
import { githubConnect, githubTools } from "./github";
import { withMcp } from "./mcp";

const github = config.github;
const KEY = `LIVE-${Date.now()}`;
let filed: number | null = null;

afterAll(async () => {
  if (!github || filed === null) return;
  await withMcp(
    () => githubConnect(github.token),
    (mcp) =>
      mcp.call("issue_write", {
        owner: github.owner,
        repo: github.repo,
        method: "update",
        issue_number: filed,
        state: "closed",
        state_reason: "completed",
      }),
  );
});

describe.skipIf(!github)("GitHub tickets", () => {
  it("files once per key, comments once, on GitHub's MCP server", async () => {
    await query("DELETE FROM filings WHERE key = $1", [KEY]);
    const tools = Object.fromEntries(
      githubTools(
        github!,
        () => githubConnect(github!.token),
        async () => true,
      ).map((t) => [t.name, t]),
    );
    const input = {
      title: "WorkBot live test: safe to ignore",
      body: "Filed by pnpm test:live to check that a key files once. It closes itself.",
      key: KEY,
    };

    const first = String(await tools.file_ticket.run(input));
    const number = Number(/^Filed #(\d+) under /.exec(first)?.[1]);
    filed = number;
    expect(first).toMatch(
      new RegExp(
        `^Filed #${number} under ${KEY}: https://github.com/${github!.owner}/${github!.repo}/issues/${number}$`,
      ),
    );
    const again = String(await tools.file_ticket.run(input));
    expect(again).toContain(`#${number} under ${KEY} (already done`);

    const comment = { number, text: "Checked by pnpm test:live.", key: KEY };
    const commented = String(await tools.comment_on_ticket.run(comment));
    expect(commented).toMatch(
      new RegExp(`^Commented on #${number} under ${KEY}: https://`),
    );
    const twice = String(await tools.comment_on_ticket.run(comment));
    expect(twice).toContain("already done");
    console.log([first, again, commented, twice].join("\n"));
  }, 60_000);
});
