import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { SIGNED_IN } from "@/lib/fixtures/signed-in";
import { listMemories, remember } from "@/lib/memory";

import { forgetAllMemories, forgetMemory } from "./actions";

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
