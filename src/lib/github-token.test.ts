import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createUser } from "./auth";
import { revokeCredential, saveCredential } from "./credentials";
import { query } from "./db";
import { fakeGitHub } from "./fixtures/fake-github";

// Records the token each GitHub connection is opened with, over the fake server.
const opened = vi.hoisted(() => ({
  tokens: [] as string[],
  github: null as null | { connect: () => Promise<unknown> },
}));
// GitHub's transport is a marker the mocked connectMcp hands to the fake; the fake's own
// in-memory transport goes to the real connectMcp.
const GITHUB = Symbol("github");
vi.mock("./mcp", async (actual) => {
  const real = await actual<typeof import("./mcp")>();
  return {
    ...real,
    remote: (_url: string, token: string) => {
      opened.tokens.push(token);
      return GITHUB;
    },
    connectMcp: (transport: Parameters<typeof real.connectMcp>[0]) =>
      (transport as unknown) === GITHUB
        ? opened.github!.connect()
        : real.connectMcp(transport),
  };
});

const { configuredTicketTools, githubToken } = await import("./github");
const { actingAs } = await import("./tool");

const KEY = Buffer.alloc(32, 5).toString("base64");
const OWN = "github_pat_11ANAANAANA0123456789abcdefghij";

beforeEach(async () => {
  vi.stubEnv("SECRETS_KEY", KEY);
  vi.stubEnv("GITHUB_REPO", "acme/tickets");
  vi.stubEnv("GITHUB_TOKEN", "deployment-token");
  opened.tokens = [];
  opened.github = fakeGitHub();
  await query("DELETE FROM users");
  await query("DELETE FROM filings");
});
afterEach(() => vi.unstubAllEnvs());

const employee = () =>
  createUser({ name: "Ana", kind: "person", role: "employee" });

/** Files one ticket through the tools as `userId`'s terminal would. */
async function file(userId?: string) {
  const [, fileTicket] = actingAs(
    "admin",
    configuredTicketTools(async () => true, userId),
  );
  return fileTicket!.run({
    title: "Printer jam",
    body: "Floor 2.",
    key: `REQ-${crypto.randomUUID().slice(0, 8)}`,
  });
}

describe("githubToken", () => {
  it("files with the person's own token when they connected one, and with GITHUB_TOKEN otherwise", async () => {
    const ana = await employee();
    expect(await file(ana.id)).toMatch(/^Filed #1/);
    expect(new Set(opened.tokens)).toEqual(new Set(["deployment-token"]));
    opened.tokens = [];
    await saveCredential(ana.id, "github", OWN);
    expect(await file(ana.id)).toMatch(/^Filed #2/);
    expect(new Set(opened.tokens)).toEqual(new Set([OWN]));
  });

  it("never uses one person's token for anyone else, a visitor or the background sync", async () => {
    const [ana, bo] = await Promise.all([
      employee(),
      createUser({ name: "Bo", kind: "person", role: "employee" }),
    ]);
    await saveCredential(ana.id, "github", OWN);
    expect(await githubToken(bo.id)).toBe("deployment-token");
    expect(await githubToken()).toBe("deployment-token");
    await file(bo.id);
    await file();
    expect(opened.tokens).not.toContain(OWN);
  });

  it("never uses a revoked token again", async () => {
    const ana = await employee();
    await saveCredential(ana.id, "github", OWN);
    await revokeCredential(ana.id, "github");
    expect(await githubToken(ana.id)).toBe("deployment-token");
  });

  it("fails loudly on a token it can't open, never falling back to GITHUB_TOKEN", async () => {
    const ana = await employee();
    await saveCredential(ana.id, "github", OWN);
    vi.stubEnv("SECRETS_KEY", Buffer.alloc(32, 6).toString("base64"));
    await expect(githubToken(ana.id)).rejects.toThrow(
      /neither SECRETS_KEY nor SECRETS_KEY_PREVIOUS/,
    );
    await expect(file(ana.id)).rejects.toThrow(/neither SECRETS_KEY/);
    expect(opened.tokens).toEqual([]);
  });

  it("offers the ticket tools wherever GITHUB_REPO is set, and says so when a write has no token at all", async () => {
    vi.stubEnv("GITHUB_TOKEN", "");
    expect(configuredTicketTools().map((t) => t.name)).toEqual(["find_ticket"]);
    await expect(githubToken()).rejects.toThrow(/No GitHub token/);
    vi.stubEnv("GITHUB_REPO", "");
    expect(configuredTicketTools()).toEqual([]);
  });
});
