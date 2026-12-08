import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { ZodError } from "zod";

import {
  countRequestsByStatus,
  createRequest,
  getRequest,
  listRequests,
  NewRequestSchema,
  parseRequestFilters,
  requestsHref,
  TITLE_MAX_LENGTH,
  updateRequestStatus,
  WorkRequestSchema,
  type NewRequest,
  type WorkRequest,
} from "./requests";

const store = globalThis as typeof globalThis & { workbotRequests?: unknown };

// Every test starts from an empty list.
beforeEach(() => {
  delete store.workbotRequests;
});

const valid = { title: "Fix the login page", team: "engineering" } as const;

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
    expectTypeOf<NewRequest>().toEqualTypeOf<{
      title: string;
      details: string;
      team: "engineering" | "design" | "product" | "operations";
      priority: "low" | "medium" | "high" | "urgent";
    }>();
    expectTypeOf<WorkRequest>().toEqualTypeOf<{
      title: string;
      details: string;
      team: "engineering" | "design" | "product" | "operations";
      priority: "low" | "medium" | "high" | "urgent";
      id: string;
      status: "open" | "in_progress" | "done";
      createdAt: Date;
    }>();
  });
});

describe("trimming", () => {
  it("removes whitespace around the title and details", () => {
    const request = createRequest({
      ...valid,
      title: "  Fix the login page \n",
      details: "\t It times out.  ",
    });

    expect(request.title).toBe("Fix the login page");
    expect(request.details).toBe("It times out.");
  });

  it("rejects a title that is only whitespace", () => {
    expect(() => createRequest({ ...valid, title: "   " })).toThrow(ZodError);
  });
});

describe("defaults", () => {
  it('sets details to "" and priority to "medium" when they are left out', () => {
    const request = createRequest(valid);

    expect(request.details).toBe("");
    expect(request.priority).toBe("medium");
  });
});

describe("rejection", () => {
  it.each([
    ["a missing title", { team: "engineering" }],
    ["an empty title", { ...valid, title: "" }],
    [
      "a title over the maximum length",
      { ...valid, title: "x".repeat(TITLE_MAX_LENGTH + 1) },
    ],
    ["a missing team", { title: "Fix the login page" }],
    ["an unknown team", { ...valid, team: "marketing" }],
    ["an unknown priority", { ...valid, priority: "someday" }],
  ])("rejects %s and stores nothing", (_, input) => {
    // Invalid on purpose: these inputs bypass the input type, as untrusted data does.
    expect(() => createRequest(input as never)).toThrow(ZodError);
    expect(listRequests()).toEqual([]);
  });

  it("names the invalid field in the error", () => {
    const result = NewRequestSchema.safeParse({ ...valid, team: "marketing" });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["team"]);
  });
});

describe("createRequest", () => {
  it("returns the stored request with an id and a creation date", () => {
    const request = createRequest(valid);

    expect(WorkRequestSchema.parse(request)).toEqual(request);
    expect(listRequests()).toEqual([request]);
  });

  it("starts every request as open", () => {
    expect(createRequest(valid).status).toBe("open");
  });

  it("gives every request a different id", () => {
    const first = createRequest(valid);
    const second = createRequest(valid);

    expect(first.id).not.toBe(second.id);
  });
});

describe("getRequest", () => {
  it("returns the request with the given id", () => {
    createRequest({ ...valid, title: "Other" });
    const request = createRequest(valid);

    expect(getRequest(request.id)).toEqual(request);
  });

  it("returns undefined for an unknown id", () => {
    createRequest(valid);

    expect(getRequest("not-a-request")).toBeUndefined();
  });
});

describe("listRequests", () => {
  it("returns an empty list when there are no requests", () => {
    expect(listRequests()).toEqual([]);
  });

  it("returns requests newest first", () => {
    const first = createRequest({ ...valid, title: "First" });
    const second = createRequest({ ...valid, title: "Second" });

    expect(listRequests().map((r) => r.id)).toEqual([second.id, first.id]);
  });

  it("returns a copy, so changing it does not change the store", () => {
    createRequest(valid);
    listRequests().pop();

    expect(listRequests()).toHaveLength(1);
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

describe("listRequests with filters", () => {
  it("returns only the requests that match every filter, newest first", () => {
    const designOpen = createRequest({ ...valid, team: "design" });
    const designDone = createRequest({ ...valid, team: "design" });
    designDone.status = "done";
    const newerDesignOpen = createRequest({ ...valid, team: "design" });
    createRequest({ ...valid, team: "product" });

    const ids = (filters: Parameters<typeof listRequests>[0]) =>
      listRequests(filters).map((r) => r.id);

    expect(ids({ team: "design" })).toEqual([
      newerDesignOpen.id,
      designDone.id,
      designOpen.id,
    ]);
    expect(ids({ status: "done" })).toEqual([designDone.id]);
    expect(ids({ team: "design", status: "open" })).toEqual([
      newerDesignOpen.id,
      designOpen.id,
    ]);
    expect(ids({ team: "operations" })).toEqual([]);
    expect(ids({})).toHaveLength(4);
  });
});

describe("countRequestsByStatus", () => {
  it("counts every status as 0 when there are no requests", () => {
    expect(countRequestsByStatus()).toEqual({
      open: 0,
      in_progress: 0,
      done: 0,
    });
  });

  it("counts the requests in each status", () => {
    createRequest(valid);
    createRequest(valid);
    updateRequestStatus(createRequest(valid).id, "done");
    updateRequestStatus(createRequest(valid).id, "in_progress");

    expect(countRequestsByStatus()).toEqual({
      open: 2,
      in_progress: 1,
      done: 1,
    });
  });
});

describe("updateRequestStatus", () => {
  it("changes the status of that request only and returns it", () => {
    const other = createRequest(valid);
    const request = createRequest(valid);

    expect(updateRequestStatus(request.id, "in_progress")).toMatchObject({
      id: request.id,
      status: "in_progress",
    });
    expect(getRequest(request.id)?.status).toBe("in_progress");
    expect(getRequest(other.id)?.status).toBe("open");
  });

  it("keeps the other fields", () => {
    const request = createRequest({ ...valid, priority: "urgent" });
    const before = { ...request };

    updateRequestStatus(request.id, "done");

    expect(getRequest(request.id)).toEqual({ ...before, status: "done" });
  });

  it("returns undefined and changes nothing for an unknown id", () => {
    createRequest(valid);

    expect(updateRequestStatus(crypto.randomUUID(), "done")).toBeUndefined();
    expect(countRequestsByStatus()).toEqual({
      open: 1,
      in_progress: 0,
      done: 0,
    });
  });
});

describe("the in-memory list", () => {
  it("is shared through globalThis, so a fresh copy of the module sees it", async () => {
    const request = createRequest(valid);

    vi.resetModules();
    const fresh = await import("./requests");

    expect(fresh.listRequests()).toEqual([request]);
    expect(store.workbotRequests).toEqual([request]);
  });
});
