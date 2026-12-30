import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { query as sql } from "@/lib/db";
import { exportSheet } from "@/lib/fixtures/sheets";
import { query, say, scripted } from "@/lib/fixtures/sql-model";
import { storeSheet, type StoredSheet } from "@/lib/sheets";

import { askSheet, type QuestionState } from "./actions";

// Signed in as an admin: src/lib/protected.test.ts checks that a viewer or above may ask.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

// The caller's IP, for the hourly budget; no visitor cookie, so calls are traced as api.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "203.0.113.9" }),
  cookies: async () => ({ get: () => undefined }),
}));

// The analyze route's model is a scripted one; the sandbox and the loop are real.
const model = vi.hoisted(() => ({
  current: null as unknown,
  tasks: [] as string[],
}));
vi.mock("@/lib/routing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/routing")>();
  return {
    ...actual,
    modelFor: (task: string) => {
      model.tasks.push(task);
      return model.current;
    },
  };
});

const START: QuestionState = { question: "", answer: null, error: null };
const asked = (question: string) => {
  const data = new FormData();
  data.append("question", question);
  return data;
};

let stored: StoredSheet;
beforeAll(async () => {
  await sql("DELETE FROM sheets");
  stored = await storeSheet({
    name: "orders.xlsx",
    bytes: await exportSheet(40),
    uploadedBy: "Test admin",
  });
}, 60_000);
beforeEach(async () => {
  await sql("DELETE FROM chat_requests");
  model.tasks = [];
});

describe("askSheet", () => {
  it("answers on the analyze route with the figure, its SQL and rows, and counts one turn", async () => {
    model.current = scripted([
      [query("DROP TABLE sheet")],
      [query("SELECT sum(quantity) AS units FROM sheet")],
      [say("155 units.")],
    ]).model;

    const state = await askSheet(stored.id, START, asked(" How many units? "));

    expect(model.tasks).toEqual(["analyze"]);
    expect(state).toEqual({
      question: "How many units?",
      error: null,
      answer: {
        answer: "155 units.",
        stopped: "answered",
        queries: [
          {
            sql: "DROP TABLE sheet",
            ok: false,
            error: "Only a SELECT may run, not DROP.",
          },
          {
            sql: "SELECT sum(quantity) AS units FROM sheet",
            ok: true,
            columns: ["units"],
            rows: [[155]],
            more: false,
          },
        ],
      },
    });
    const [turns] = await sql(
      "SELECT count(*)::int AS n FROM chat_requests WHERE ip = '203.0.113.9'",
    );
    expect(turns).toEqual({ n: 1 });
  });

  it("refuses an empty or overlong question, an unknown sheet and a spent budget before any model call", async () => {
    model.current = null;
    expect(await askSheet(stored.id, START, asked("  "))).toMatchObject({
      error: "Ask a question.",
    });
    expect(
      await askSheet(stored.id, START, asked("x".repeat(1_001))),
    ).toMatchObject({
      error: "Keep the question under 1000 characters.",
    });
    expect(
      await askSheet(crypto.randomUUID(), START, asked("How many?")),
    ).toMatchObject({ error: "This sheet is gone." });

    await sql(
      `INSERT INTO chat_requests (ip) SELECT '203.0.113.9' FROM generate_series(1, $1)`,
      [CHAT_REQUESTS_PER_HOUR],
    );
    expect(await askSheet(stored.id, START, asked("How many?"))).toMatchObject({
      answer: null,
      error: expect.stringMatching(/hourly limit/),
    });
    expect(model.tasks).toEqual([]);
  });
});
