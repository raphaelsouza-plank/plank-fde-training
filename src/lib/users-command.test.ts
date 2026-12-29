import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { userOf } from "./auth";
import { openCredential } from "./credentials";
import { query } from "./db";
import { runUsers } from "./users-command";

const bearer = (key: string) => new Headers({ authorization: `Bearer ${key}` });
const keyIn = (output: string) => /(wbk_\S+)$/m.exec(output)![1]!;
const keyIdIn = (output: string) => /^Key (\S+)/m.exec(output)![1]!;

beforeEach(async () => {
  await query("DELETE FROM users");
});

describe("pnpm users", () => {
  it("makes the first admin in the terminal, with a key that signs in", async () => {
    expect(await runUsers(["list"])).toContain("No users yet");

    const output = await runUsers(["add", "Ana Lima", "--role", "admin"]);
    expect(output).toMatch(/^Added Ana Lima \(admin, person\)/);
    expect(await userOf(bearer(keyIn(output)))).toMatchObject({
      name: "Ana Lima",
      role: "admin",
    });
  });

  it("adds a service, issues it a second key and revokes the first", async () => {
    const added = await runUsers([
      "add",
      "Nightly sync",
      "--role",
      "agent",
      "--service",
    ]);
    const userId = /\) (\S+)$/m.exec(added)![1]!;
    const second = await runUsers(["key", userId]);

    expect(await runUsers(["revoke", keyIdIn(added)])).toContain(
      "its sessions end now",
    );
    expect(await userOf(bearer(keyIn(added)))).toBeNull();
    expect(await userOf(bearer(keyIn(second)))).toMatchObject({
      kind: "service",
    });

    const listed = await runUsers(["list"]);
    expect(listed).toContain("Nightly sync (agent, service)");
    expect(listed).toMatch(/revoked/);
    expect(listed).not.toContain("wbk_");
  });

  it("refuses a bad command loudly, with its usage, storing nothing", async () => {
    for (const args of [
      [],
      ["frob"],
      ["add", "Bo", "--role", "owner"],
      ["add", "", "--role", "admin"],
      ["key", "not-an-id"],
      ["key", crypto.randomUUID()],
      ["revoke", "x"],
      ["list", "extra"],
    ]) {
      await expect(runUsers(args), args.join(" ")).rejects.toThrow(/Usage:/);
    }
    expect(await query("SELECT * FROM users")).toEqual([]);
  });
});

describe("pnpm users and GitHub tokens", () => {
  const KEY_A = Buffer.alloc(32, 11).toString("base64");
  const KEY_B = Buffer.alloc(32, 12).toString("base64");
  const TOKEN = "github_pat_11ANAANAANA0123456789abcdefghij";
  const stdin = (text: string) => async () => text;
  const idOf = (added: string) => /\) (\S+)$/m.exec(added)![1]!;

  beforeEach(() => vi.stubEnv("SECRETS_KEY", KEY_A));
  afterEach(() => vi.unstubAllEnvs());

  it("connects a person's token from standard input, sealed, lists it without it, and disconnects it", async () => {
    const id = idOf(await runUsers(["add", "Ana", "--role", "employee"]));
    const output = await runUsers(["connect", id], stdin(`${TOKEN}\n`));
    expect(output).toContain("sealed: only its ciphertext is kept");
    expect(output).not.toContain(TOKEN);
    expect(await openCredential(id, "github")).toBe(TOKEN);

    const listed = await runUsers(["list"]);
    expect(listed).toMatch(/GitHub token connected \d{4}-/);
    expect(listed).not.toContain(TOKEN);

    expect(await runUsers(["disconnect", id])).toContain("never used again");
    expect(await openCredential(id, "github")).toBeNull();
    expect(await runUsers(["disconnect", id])).toContain("no GitHub token");
  });

  it("refuses a token on the command line, an empty one and an unknown user, storing nothing", async () => {
    const id = idOf(await runUsers(["add", "Ana", "--role", "employee"]));
    await expect(runUsers(["connect", id, TOKEN], stdin(""))).rejects.toThrow(
      /Unexpected/,
    );
    await expect(runUsers(["connect", id], stdin(""))).rejects.toThrow(
      /standard input/,
    );
    await expect(
      runUsers(["connect", crypto.randomUUID()], stdin(TOKEN)),
    ).rejects.toThrow(/No user has the id/);
    await expect(runUsers(["connect", "ana"], stdin(TOKEN))).rejects.toThrow(
      /Usage:/,
    );
    vi.stubEnv("SECRETS_KEY", "");
    await expect(runUsers(["connect", id], stdin(TOKEN))).rejects.toThrow(
      /SECRETS_KEY isn't set/,
    );
    expect(await query("SELECT id FROM credentials")).toEqual([]);
  });

  it("reseals every token under the new key in one command, after which the old key can go", async () => {
    const id = idOf(await runUsers(["add", "Ana", "--role", "employee"]));
    await runUsers(["connect", id], stdin(TOKEN));

    vi.stubEnv("SECRETS_KEY", KEY_B);
    vi.stubEnv("SECRETS_KEY_PREVIOUS", KEY_A);
    expect(await runUsers(["reseal"])).toMatch(/^Resealed 1 token/);
    vi.stubEnv("SECRETS_KEY_PREVIOUS", "");
    expect(await openCredential(id, "github")).toBe(TOKEN);
    await expect(runUsers(["reseal", "extra"])).rejects.toThrow(/Unexpected/);
  });
});
