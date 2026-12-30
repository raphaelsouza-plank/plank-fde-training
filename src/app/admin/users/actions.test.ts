import { beforeEach, describe, expect, it, vi } from "vitest";

import { listUsers, userOf } from "@/lib/auth";
import { query } from "@/lib/db";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

const { addKey, addUser, revoke } = await import("./actions");

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const keyIn = (saved = "") => /(wbk_\S+)$/.exec(saved)![1]!;
const bearer = (key: string) => new Headers({ authorization: `Bearer ${key}` });

beforeEach(async () => {
  await query("DELETE FROM users");
});

describe("/admin/users", () => {
  it("adds a person, issues a second key beside the first, and revokes one", async () => {
    const added = await addUser(
      { error: null },
      form({ name: "Bo", kind: "person", role: "employee" }),
    );
    const first = keyIn(added.saved);
    const [bo] = await listUsers();

    const second = keyIn(
      (await addKey({ error: null }, form({ user: bo!.id }))).saved,
    );
    expect(await userOf(bearer(first))).toMatchObject({
      name: "Bo",
      role: "employee",
    });
    expect(await userOf(bearer(second))).toMatchObject({ name: "Bo" });

    const [oldest] = (await listUsers())[0]!.keys;
    expect(
      await revoke({ error: null }, form({ key: oldest!.id })),
    ).toMatchObject({
      saved: "Revoked: its sessions have ended.",
    });
    expect(await userOf(bearer(first))).toBeNull();
    expect(await userOf(bearer(second))).not.toBeNull();
  });

  it("refuses a bad form with a message, keeping what was typed and storing nothing", async () => {
    const refused = await addUser(
      { error: null },
      form({ name: "Bo", kind: "person", role: "owner" }),
    );
    expect(refused.error).toBeTruthy();
    expect(refused.values).toMatchObject({ name: "Bo", role: "owner" });
    expect(
      await addKey({ error: null }, form({ user: crypto.randomUUID() })),
    ).toEqual({
      error: "No such user.",
    });
    expect(await revoke({ error: null }, form({ key: "x" }))).toEqual({
      error: "No live key has that id.",
    });
    expect(await listUsers()).toEqual([]);
  });
});
