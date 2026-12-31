import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { connected, openCredential } from "@/lib/credentials";
import { query } from "@/lib/db";
import { saveConversation } from "@/lib/history";
import { SIGNED_IN } from "@/lib/fixtures/signed-in";
import { listMemories, remember } from "@/lib/memory";

import {
  connectGithub,
  disconnectGithub,
  forgetAllMemories,
  forgetMemory,
  linkSlack,
} from "./actions";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh }));

// The signed-in admin's memory, and a browser visitor's.
const ADMIN = `user:${SIGNED_IN.id}`;
const VISITOR = "1c7c5c9f-4d2a-4e3b-8f6a-8b9c0d1e2f3a";

beforeEach(async () => {
  refresh.mockClear();
  await query("DELETE FROM memories");
  await remember(ADMIN, [
    { kind: "work", text: "The person is a designer." },
    { kind: "preference", text: "The person likes short answers." },
  ]);
  await remember(VISITOR, [
    { kind: "work", text: "The person is an engineer." },
  ]);
});

const texts = async (who: string) =>
  (await listMemories(who)).map((memory) => memory.text);

describe("forgetMemory", () => {
  it("forgets the signed-in admin's memory by its id, then refreshes the page", async () => {
    const [designer] = await listMemories(ADMIN);

    await forgetMemory(designer!.id);

    expect(await texts(ADMIN)).toEqual(["The person likes short answers."]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("can't forget someone else's memory, even with its id", async () => {
    const [engineer] = await listMemories(VISITOR);

    await forgetMemory(engineer!.id);

    expect(await texts(VISITOR)).toEqual(["The person is an engineer."]);
    expect(await listMemories(ADMIN)).toHaveLength(2);
  });

  it("changes nothing for an id that isn't a UUID", async () => {
    await forgetMemory("1 OR 1=1");
    await forgetMemory("");

    expect(await listMemories(ADMIN)).toHaveLength(2);
  });
});

describe("forgetAllMemories", () => {
  it("forgets every memory of the signed-in admin, and no one else's", async () => {
    await forgetAllMemories();

    expect(await listMemories(ADMIN)).toEqual([]);
    expect(await texts(VISITOR)).toEqual(["The person is an engineer."]);
    expect(refresh).toHaveBeenCalledOnce();
  });
});

describe("the GitHub token on /admin/settings", () => {
  const TOKEN = "github_pat_11ADMINADMIN0123456789abcdefghij";
  const tokenForm = (token: string) => {
    const data = new FormData();
    data.set("token", token);
    return data;
  };

  beforeEach(async () => {
    vi.stubEnv("SECRETS_KEY", Buffer.alloc(32, 3).toString("base64"));
    await query("DELETE FROM users");
    await query(
      `INSERT INTO users (id, name, kind, role) VALUES ($1, $2, $3, $4)`,
      [SIGNED_IN.id, SIGNED_IN.name, SIGNED_IN.kind, SIGNED_IN.role],
    );
  });
  afterEach(() => vi.unstubAllEnvs());

  it("connects the signed-in person's own token, sealed, and disconnects it", async () => {
    const answer = await connectGithub({ error: null }, tokenForm(TOKEN));
    expect(answer).toEqual({
      error: null,
      saved: "Connected: only its sealed form is kept.",
    });
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
    expect(await openCredential(SIGNED_IN.id, "github")).toBe(TOKEN);
    expect(await connected(SIGNED_IN.id, "github")).not.toBeNull();

    await disconnectGithub();
    expect(await connected(SIGNED_IN.id, "github")).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it("refuses a malformed token, or one with no SECRETS_KEY to seal it, never echoing it back", async () => {
    const short = await connectGithub({ error: null }, tokenForm("abc"));
    expect(short.error).toMatch(/20 to 255 characters/);
    expect(short.values).toBeUndefined();

    vi.stubEnv("SECRETS_KEY", "");
    const unsealed = await connectGithub({ error: null }, tokenForm(TOKEN));
    expect(unsealed.error).toMatch(/no SECRETS_KEY/);
    expect(JSON.stringify(unsealed)).not.toContain(TOKEN);
    expect(await connected(SIGNED_IN.id, "github")).toBeNull();
  });
});

describe("linkSlack", () => {
  it("makes a code for the signed-in employee and their latest conversation", async () => {
    await query("DELETE FROM link_codes");
    await query("DELETE FROM conversations");
    const said = (id: string) => ({
      id,
      role: "user" as const,
      parts: [{ type: "text" as const, text: "Hi" }],
      metadata: { channel: "web" },
    });
    await saveConversation(ADMIN, "older", [said("m1")]);
    await query(
      "UPDATE conversations SET updated_at = now() - interval '1 day'",
    );
    await saveConversation(ADMIN, "newer", [said("m2")]);
    await saveConversation(VISITOR, "someone-else", [said("m3")]);

    const result = await linkSlack();

    expect(result).toMatchObject({ code: expect.stringMatching(/^\w{8}$/) });
    expect(await query("SELECT person, conversation FROM link_codes")).toEqual([
      { person: ADMIN, conversation: "newer" },
    ]);
  });
});
