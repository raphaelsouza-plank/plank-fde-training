import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";

import { listRequests } from "@/lib/requests";

import { submitRequest, type RequestFormState } from "./actions";

// In Next.js, redirect() throws to end the action. Stand in with an error that
// carries the target, so the tests can see where the action redirected.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));

const INITIAL: RequestFormState = {
  errors: {},
  values: { title: "", details: "", team: "", priority: "medium" },
};

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(async () => {
  await query("DELETE FROM requests");
});

describe("submitRequest", () => {
  it("stores a valid request and redirects to the list", async () => {
    await expect(
      submitRequest(
        INITIAL,
        form({
          title: "  Fix the login page ",
          details: "It times out.",
          team: "engineering",
          priority: "high",
        }),
      ),
    ).rejects.toThrow("redirect:/requests");

    expect(await listRequests()).toMatchObject([
      {
        title: "Fix the login page",
        details: "It times out.",
        team: "engineering",
        priority: "high",
      },
    ]);
  });

  it("uses the default priority when none is chosen", async () => {
    await expect(
      submitRequest(
        INITIAL,
        form({ title: "Fix the login page", team: "design", priority: "" }),
      ),
    ).rejects.toThrow("redirect:/requests");

    expect((await listRequests())[0]?.priority).toBe("medium");
  });

  it("returns field errors and the submitted values, and stores nothing", async () => {
    const state = await submitRequest(
      INITIAL,
      form({
        title: "   ",
        details: "Some details",
        team: "",
        priority: "low",
      }),
    );

    expect(state.errors).toEqual({
      title: ["Title is required."],
      team: ["Choose a team."],
    });
    expect(state.values).toEqual({
      title: "   ",
      details: "Some details",
      team: "",
      priority: "low",
    });
    expect(await listRequests()).toEqual([]);
  });

  it("rejects values outside the allowed teams and priorities", async () => {
    const state = await submitRequest(
      INITIAL,
      form({ title: "Fix it", team: "marketing", priority: "someday" }),
    );

    expect(state.errors).toEqual({
      team: ["Choose a team."],
      priority: ["Choose a priority."],
    });
  });

  it("treats missing fields as empty", async () => {
    const state = await submitRequest(INITIAL, new FormData());

    expect(Object.keys(state.errors).sort()).toEqual(["team", "title"]);
  });
});
