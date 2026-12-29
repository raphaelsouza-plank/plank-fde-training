import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createUser, getUser } from "./auth";
import {
  connected,
  connectedByUser,
  openCredential,
  resealAll,
  revokeCredential,
  saveCredential,
} from "./credentials";
import { query } from "./db";
import { fingerprintOf } from "./secrets";

const KEY_A = Buffer.alloc(32, 7).toString("base64");
const KEY_B = Buffer.alloc(32, 9).toString("base64");
const TOKEN = "github_pat_11ANAANAANA0123456789abcdefghij";
const OTHER = "github_pat_11BOBOBOBOB0123456789abcdefghij";

const person = (name: string) =>
  createUser({ name, kind: "person", role: "employee" });

/** Every row of every table in the public schema, as text. */
async function everyRow(): Promise<string> {
  const tables = await query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  const dumps = await Promise.all(
    tables.map(({ table_name }) =>
      query<{ row: string }>(
        `SELECT row_to_json(t)::text AS row FROM "${table_name}" t`,
      ),
    ),
  );
  return dumps
    .flat()
    .map(({ row }) => row)
    .join("\n");
}

beforeEach(async () => {
  vi.stubEnv("SECRETS_KEY", KEY_A);
  await query("DELETE FROM users");
});
afterEach(() => vi.unstubAllEnvs());

describe("credentials", () => {
  it("keeps a token only as ciphertext with its key's fingerprint: the plaintext is nowhere in the database", async () => {
    const ana = await person("Ana");
    const saved = await saveCredential(ana.id, "github", TOKEN);
    expect(Object.keys(saved).sort()).toEqual(["created_at", "id", "user_id"]);

    const [row] = await query<{ fingerprint: string; sealed: string }>(
      `SELECT fingerprint, sealed FROM credentials WHERE user_id = $1`,
      [ana.id],
    );
    expect(row!.fingerprint).toBe(fingerprintOf(Buffer.from(KEY_A, "base64")));
    expect(row!.sealed).not.toContain(TOKEN);
    const dump = await everyRow();
    expect(dump).toContain(row!.sealed);
    expect(dump).not.toContain(TOKEN);
    expect(dump).not.toContain(Buffer.from(TOKEN).toString("base64"));
  });

  it("opens a token for its own user only", async () => {
    const [ana, bo] = await Promise.all([person("Ana"), person("Bo")]);
    await saveCredential(ana.id, "github", TOKEN);
    expect(await openCredential(ana.id, "github")).toBe(TOKEN);
    expect(await openCredential(bo.id, "github")).toBeNull();

    // Ana's sealed token copied onto Bo's row doesn't open for Bo.
    await saveCredential(bo.id, "github", OTHER);
    await query(
      `UPDATE credentials SET sealed = (SELECT sealed FROM credentials WHERE user_id = $1)
       WHERE user_id = $2`,
      [ana.id, bo.id],
    );
    await expect(openCredential(bo.id, "github")).rejects.toThrow(
      /sealed for someone else/,
    );
  });

  it("shows only that a token is connected and since when, replaces it, and never uses a revoked one", async () => {
    const ana = await person("Ana");
    expect(await connected(ana.id, "github")).toBeNull();
    const first = await saveCredential(ana.id, "github", TOKEN);
    expect(await connected(ana.id, "github")).toEqual(first);

    const second = await saveCredential(ana.id, "github", OTHER);
    expect(await openCredential(ana.id, "github")).toBe(OTHER);
    expect(await connectedByUser("github")).toEqual(
      new Map([[ana.id, second]]),
    );

    expect(await revokeCredential(ana.id, "github")).toBe(true);
    expect(await revokeCredential(ana.id, "github")).toBe(false);
    expect(await openCredential(ana.id, "github")).toBeNull();
    expect(await connected(ana.id, "github")).toBeNull();
    expect((await connectedByUser("github")).size).toBe(0);
  });

  it("keeps the old token when saving a new one fails, and two saves at once leave one live token", async () => {
    const ana = await person("Ana");
    await saveCredential(ana.id, "github", TOKEN);
    vi.stubEnv("SECRETS_KEY", "");
    await expect(saveCredential(ana.id, "github", OTHER)).rejects.toThrow();
    vi.stubEnv("SECRETS_KEY", KEY_A);
    expect(await openCredential(ana.id, "github")).toBe(TOKEN);

    await Promise.all([
      saveCredential(ana.id, "github", OTHER),
      saveCredential(ana.id, "github", OTHER),
    ]);
    expect(
      await query(`SELECT id FROM credentials WHERE revoked_at IS NULL`),
    ).toHaveLength(1);
    expect(await openCredential(ana.id, "github")).toBe(OTHER);
  });

  it("refuses a malformed token and an unknown user, storing nothing", async () => {
    const ana = await person("Ana");
    for (const bad of [
      "",
      "short",
      "two words that are long enough",
      "x".repeat(256),
    ]) {
      await expect(saveCredential(ana.id, "github", bad)).rejects.toThrow();
    }
    await expect(
      saveCredential(crypto.randomUUID(), "github", TOKEN),
    ).rejects.toThrow();
    expect(await query(`SELECT id FROM credentials`)).toEqual([]);
  });

  it("rotates: with the old key kept as the previous one every token opens, and a reseal moves them all to the new key", async () => {
    const [ana, bo] = await Promise.all([person("Ana"), person("Bo")]);
    await saveCredential(ana.id, "github", TOKEN);
    await saveCredential(bo.id, "github", OTHER);

    vi.stubEnv("SECRETS_KEY", KEY_B);
    await expect(openCredential(ana.id, "github")).rejects.toThrow(
      /neither SECRETS_KEY nor SECRETS_KEY_PREVIOUS/,
    );
    vi.stubEnv("SECRETS_KEY_PREVIOUS", KEY_A);
    expect(await openCredential(ana.id, "github")).toBe(TOKEN);

    expect(await resealAll()).toBe(2);
    expect(await resealAll()).toBe(0);
    const fingerprints = await query<{ fingerprint: string }>(
      `SELECT DISTINCT fingerprint FROM credentials`,
    );
    expect(fingerprints).toEqual([
      { fingerprint: fingerprintOf(Buffer.from(KEY_B, "base64")) },
    ]);

    // The old key can go: every token still opens under the new one alone.
    vi.stubEnv("SECRETS_KEY_PREVIOUS", "");
    expect(await openCredential(ana.id, "github")).toBe(TOKEN);
    expect(await openCredential(bo.id, "github")).toBe(OTHER);
  });

  it("stops a reseal on a token no key opens, changing nothing after it", async () => {
    const ana = await person("Ana");
    await saveCredential(ana.id, "github", TOKEN);
    vi.stubEnv("SECRETS_KEY", KEY_B);
    await expect(resealAll()).rejects.toThrow(/neither SECRETS_KEY/);
    const [row] = await query<{ fingerprint: string }>(
      `SELECT fingerprint FROM credentials`,
    );
    expect(row!.fingerprint).toBe(fingerprintOf(Buffer.from(KEY_A, "base64")));
  });

  it("finds a user by id, and no one for an unknown id", async () => {
    const ana = await person("Ana");
    expect(await getUser(ana.id)).toEqual(ana);
    expect(await getUser(crypto.randomUUID())).toBeNull();
  });
});
