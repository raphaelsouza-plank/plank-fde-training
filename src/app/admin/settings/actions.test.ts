import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { listMemories, remember } from "@/lib/memory";

import { forgetAllMemories, forgetMemory } from "./actions";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

// The request's visitor cookie, set per test.
const visitor = vi.hoisted(() => ({ id: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "workbot_visitor" && visitor.id
        ? { name, value: visitor.id }
        : undefined,
  }),
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh }));

const ANA = "0b6b4b8e-3c1f-4d2a-9e5f-7a8b9c0d1e2f";
const BEN = "1c7c5c9f-4d2a-4e3b-8f6a-8b9c0d1e2f3a";

beforeEach(async () => {
  visitor.id = undefined;
  refresh.mockClear();
  await query("DELETE FROM memories");
  await remember(ANA, [
    { kind: "work", text: "The person is a designer." },
    { kind: "preference", text: "The person likes short answers." },
  ]);
  await remember(BEN, [{ kind: "work", text: "The person is an engineer." }]);
});

const texts = async (who: string) =>
  (await listMemories(who)).map((memory) => memory.text);

describe("forgetMemory", () => {
  it("forgets the visitor's memory by its id, then refreshes the page", async () => {
    visitor.id = ANA;
    const [designer] = await listMemories(ANA);

    await forgetMemory(designer!.id);

    expect(await texts(ANA)).toEqual(["The person likes short answers."]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("can't forget someone else's memory, even with its id", async () => {
    visitor.id = ANA;
    const [engineer] = await listMemories(BEN);

    await forgetMemory(engineer!.id);

    expect(await texts(BEN)).toEqual(["The person is an engineer."]);
    expect(await listMemories(ANA)).toHaveLength(2);
  });

  it("changes nothing for an id that isn't a UUID, or without a visitor id", async () => {
    visitor.id = ANA;
    await forgetMemory("1 OR 1=1");
    await forgetMemory("");

    visitor.id = undefined;
    const [designer] = await listMemories(ANA);
    await forgetMemory(designer!.id);

    expect(await listMemories(ANA)).toHaveLength(2);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("forgetAllMemories", () => {
  it("forgets every memory of the visitor, and no one else's", async () => {
    visitor.id = ANA;
    await forgetAllMemories();

    expect(await listMemories(ANA)).toEqual([]);
    expect(await texts(BEN)).toEqual(["The person is an engineer."]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("forgets nothing without a visitor id", async () => {
    await forgetAllMemories();

    expect(await listMemories(ANA)).toHaveLength(2);
    expect(await listMemories(BEN)).toHaveLength(1);
  });
});
