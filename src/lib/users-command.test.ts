import { beforeEach, describe, expect, it } from "vitest";

import { userOf } from "./auth";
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
