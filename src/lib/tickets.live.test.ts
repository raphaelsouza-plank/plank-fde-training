/**
 * The reconciliation against GitHub's real MCP server, only by `pnpm test:live` (only
 * this one: `pnpm test:live -t "GitHub reconcile"`). It needs GITHUB_TOKEN and
 * GITHUB_REPO in `.env.local` and costs nothing: GitHub's API is free. It only reads the
 * repository, into the run's throwaway in-memory database: a full pull, which must
 * bring open and closed issues, then a second one right after, which must find nothing
 * missed or gone.
 */
import { describe, expect, it } from "vitest";

import { config } from "./config";
import { githubConnect } from "./github";
import { withMcp } from "./mcp";
import { listTickets, pullTickets } from "./tickets";

const github = config.github;

describe.skipIf(!github)("GitHub reconcile", () => {
  it("pulls open and closed issues, then finds nothing missed or gone", async () => {
    const reconcile = () =>
      withMcp(
        () => githubConnect(github!.token),
        (mcp) => pullTickets(mcp, github!, { full: true }),
      );

    const first = await reconcile();
    const states = new Set((await listTickets()).map((t) => t.state));
    const second = await reconcile();
    console.log({ first, states: [...states], second });

    expect(first.pulled).toBeGreaterThan(0);
    expect(states).toEqual(new Set(["open", "closed"]));
    expect(second).toEqual({ pulled: first.pulled, missed: 0, gone: 0 });
  }, 120_000);
});
