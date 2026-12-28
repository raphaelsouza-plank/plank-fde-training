import { describe, expect, expectTypeOf, it } from "vitest";

import {
  RequestDraftSchema,
  requestModel,
  requestsHref,
  type RequestDraft,
  type WorkRequest,
} from "./request-model";

/** The schemas for a customer with four teams. */
const { NewRequestSchema, RequestFiltersSchema } = requestModel([
  "engineering",
  "design",
  "product",
  "operations",
]);
const parseRequestFilters = (query: Record<string, unknown>) =>
  RequestFiltersSchema.parse(query);

describe("requestModel(teams)", () => {
  const request = { title: "Fix the login page", priority: "high" };

  it("checks the team against its list, while a client's draft takes any name", () => {
    expect(
      NewRequestSchema.safeParse({ ...request, team: "finance" }).success,
    ).toBe(false);
    expect(
      requestModel(["finance"]).NewRequestSchema.parse({
        ...request,
        team: "finance",
      }).team,
    ).toBe("finance");
    expect(RequestDraftSchema.parse({ ...request, team: "finance" }).team).toBe(
      "finance",
    );
    expect(
      RequestDraftSchema.safeParse({ ...request, team: " " }).success,
    ).toBe(false);
  });
});

describe("the request schema", () => {
  it("accepts a request with a title, details, a team and a priority", () => {
    const parsed = NewRequestSchema.parse({
      title: "Fix the login page",
      details: "It times out on Safari.",
      team: "engineering",
      priority: "high",
    });

    expect(parsed).toEqual({
      title: "Fix the login page",
      details: "It times out on Safari.",
      team: "engineering",
      priority: "high",
    });
  });

  it("exports the inferred types", () => {
    expectTypeOf<RequestDraft>().toEqualTypeOf<{
      title: string;
      details: string;
      // A configured team id: z.enum(TEAMS) checks it at runtime.
      team: string;
      priority: "low" | "medium" | "high" | "urgent";
    }>();
    expectTypeOf<WorkRequest>().toEqualTypeOf<{
      title: string;
      details: string;
      // A configured team id: z.enum(TEAMS) checks it at runtime.
      team: string;
      priority: "low" | "medium" | "high" | "urgent";
      id: string;
      status: "open" | "in_progress" | "done";
      createdAt: Date;
    }>();
  });
});

describe("parseRequestFilters", () => {
  it("reads a known team and status", () => {
    expect(
      parseRequestFilters({ team: "design", status: "in_progress" }),
    ).toEqual({ team: "design", status: "in_progress" });
  });

  it("reads no filters from an empty query", () => {
    expect(parseRequestFilters({})).toEqual({});
  });

  it.each([
    ["an unknown team", { team: "marketing" }],
    ["an unknown status", { status: "archived" }],
    ["an empty value", { team: "", status: "" }],
    ["a repeated parameter", { team: ["design", "product"] }],
    ["a value in the wrong case", { team: "Design" }],
  ])("ignores %s", (_, searchParams) => {
    const filters = parseRequestFilters(searchParams);

    expect(filters.team).toBeUndefined();
    expect(filters.status).toBeUndefined();
  });

  it("keeps a valid filter when the other one is unknown", () => {
    expect(parseRequestFilters({ team: "nope", status: "done" })).toEqual({
      team: undefined,
      status: "done",
    });
  });

  it("drops parameters it does not know", () => {
    expect(
      parseRequestFilters({ team: "product", page: "2", sort: "title" }),
    ).not.toHaveProperty("page");
  });
});

describe("requestsHref", () => {
  it("is /requests with no filters", () => {
    expect(requestsHref({})).toBe("/requests");
  });

  it("puts each filter in the query, team first", () => {
    expect(requestsHref({ team: "design" })).toBe("/requests?team=design");
    expect(requestsHref({ status: "done" })).toBe("/requests?status=done");
    expect(requestsHref({ status: "in_progress", team: "operations" })).toBe(
      "/requests?team=operations&status=in_progress",
    );
  });

  it("round-trips through parseRequestFilters", () => {
    const filters = { team: "product", status: "open" } as const;
    const query = new URL(requestsHref(filters), "http://x").searchParams;

    expect(parseRequestFilters(Object.fromEntries(query))).toEqual(filters);
  });
});
