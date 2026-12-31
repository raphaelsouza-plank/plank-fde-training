import { beforeEach, describe, expect, it, vi } from "vitest";

import { type User } from "@/lib/auth";
import { query } from "@/lib/db";

import { continueOnPhone } from "./actions";

// Who calls: a signed-in user or not, and the browser's visitor cookie or none.
const caller = vi.hoisted(() => ({
  user: null as User | null,
  visitor: undefined as string | undefined,
}));
vi.mock("@/lib/require-user", () => ({
  currentUser: async () => caller.user,
}));
vi.mock("@/lib/visitor", () => ({ visitorId: async () => caller.visitor }));

const VISITOR = "e9e9e9e9-0000-4000-8000-000000000000";
const codes = () =>
  query<{ person: string; conversation: string }>(
    "SELECT person, conversation FROM link_codes",
  );

beforeEach(async () => {
  await query("DELETE FROM link_codes");
  caller.user = null;
  caller.visitor = VISITOR;
});

describe("continueOnPhone", () => {
  it("makes a code for the browser's visitor and the open conversation", async () => {
    const result = await continueOnPhone("chat-1");

    expect(result).toMatchObject({
      code: expect.stringMatching(/^[23456789A-HJ-NP-Z]{8}$/),
    });
    expect(await codes()).toEqual([
      { person: VISITOR, conversation: "chat-1" },
    ]);
  });

  it("makes it for the signed-in user, whatever the cookie", async () => {
    caller.user = {
      id: "00000000-0000-4000-8000-0000000000aa",
      name: "Ana",
      kind: "person",
      role: "employee",
    };

    await continueOnPhone("chat-1");

    expect(await codes()).toEqual([
      {
        person: "user:00000000-0000-4000-8000-0000000000aa",
        conversation: "chat-1",
      },
    ]);
  });

  it("makes no code for a caller with no person, or a chat id that isn't one", async () => {
    for (const id of ["", "x".repeat(201), "chat\u0000"]) {
      expect(await continueOnPhone(id)).toHaveProperty("error");
    }
    caller.visitor = undefined;
    expect(await continueOnPhone("chat-1")).toHaveProperty("error");

    expect(await codes()).toEqual([]);
  });
});
