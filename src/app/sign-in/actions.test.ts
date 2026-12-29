import { beforeEach, describe, expect, it, vi } from "vitest";

import { createUser, issueKey, userOf } from "@/lib/auth";
import { query } from "@/lib/db";
import { SESSION_COOKIE, SESSION_SECONDS } from "@/lib/sign-in";

// The cookie jar the action writes, and redirect() as an error that names its target.
const jar = vi.hoisted(() => ({
  set: [] as {
    name: string;
    value: string;
    options: Record<string, unknown>;
  }[],
  value: undefined as string | undefined,
  deleted: [] as string[],
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-proto": "https" }),
  cookies: async () => ({
    get: () => (jar.value ? { value: jar.value } : undefined),
    set: (name: string, value: string, options: Record<string, unknown>) =>
      jar.set.push({ name, value, options }),
    delete: (name: string) => jar.deleted.push(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

const { signIn, signOut } = await import("./actions");

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

let key: string;
beforeEach(async () => {
  await query("DELETE FROM users");
  jar.set = [];
  jar.deleted = [];
  jar.value = undefined;
  const ana = await createUser({
    name: "Ana",
    kind: "person",
    role: "employee",
  });
  key = (await issueKey(ana.id)).key;
});

describe("signIn", () => {
  it("trades a key for a 7-day httpOnly session cookie, then goes back to the page asked for", async () => {
    await expect(
      signIn({ error: null }, form({ key, next: "/requests?team=it" })),
    ).rejects.toThrow("redirect /requests?team=it");

    const [cookie] = jar.set;
    expect(cookie).toMatchObject({
      name: SESSION_COOKIE,
      options: { httpOnly: true, sameSite: "lax", secure: true, path: "/" },
    });
    const seconds =
      ((cookie!.options.expires as Date).getTime() - Date.now()) / 1000;
    expect(seconds).toBeGreaterThan(SESSION_SECONDS - 60);
    expect(seconds).toBeLessThanOrEqual(SESSION_SECONDS);
    expect(
      await userOf(
        new Headers({ cookie: `${SESSION_COOKIE}=${cookie!.value}` }),
      ),
    ).toMatchObject({ name: "Ana" });
  });

  it.each([
    "/\\attacker.example",
    "//attacker.example",
    "https://attacker.example",
  ])("keeps a sign-in link to %s on this site", async (next) => {
    await expect(signIn({ error: null }, form({ key, next }))).rejects.toThrow(
      /^redirect \/$/,
    );
  });

  it("refuses an empty, unknown or revoked key with a message, and sets no cookie", async () => {
    expect(
      await signIn({ error: null }, form({ key: " ", next: "/" })),
    ).toEqual({
      error: "Enter your key.",
    });
    expect(
      await signIn(
        { error: null },
        form({ key: `wbk_${"A".repeat(43)}`, next: "/" }),
      ),
    ).toEqual({ error: "That key doesn't open a session." });
    await query("UPDATE keys SET revoked_at = now()");
    expect(await signIn({ error: null }, form({ key, next: "/" }))).toEqual({
      error: "That key doesn't open a session.",
    });
    expect(jar.set).toEqual([]);
  });
});

describe("signOut", () => {
  it("ends the session and forgets its cookie", async () => {
    await signIn({ error: null }, form({ key, next: "/" })).catch(() => {});
    jar.value = jar.set[0]!.value;

    await expect(signOut()).rejects.toThrow("redirect /sign-in");
    expect(jar.deleted).toEqual([SESSION_COOKIE]);
    expect(
      await userOf(new Headers({ cookie: `${SESSION_COOKIE}=${jar.value}` })),
    ).toBeNull();
  });
});
