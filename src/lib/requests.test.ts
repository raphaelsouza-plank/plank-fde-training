import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

import { query } from "./db";
import {
  NewRequestSchema,
  TITLE_MAX_LENGTH,
  WorkRequestSchema,
} from "./request-model";
import {
  countRequestsByStatus,
  createRequest,
  getRequest,
  listRequests,
  updateRequest,
} from "./requests";

// The unit project runs against an in-memory database; every test starts empty.
beforeEach(async () => {
  await query("DELETE FROM requests");
});

const valid = { title: "Fix the login page", team: "engineering" } as const;

describe("trimming", () => {
  it("removes whitespace around the title and details", async () => {
    const request = await createRequest({
      ...valid,
      title: "  Fix the login page \n",
      details: "\t It times out.  ",
    });

    expect(request.title).toBe("Fix the login page");
    expect(request.details).toBe("It times out.");
  });

  it("rejects a title that is only whitespace", async () => {
    await expect(createRequest({ ...valid, title: "   " })).rejects.toThrow(
      ZodError,
    );
  });
});

describe("defaults", () => {
  it('sets details to "" and priority to "medium" when they are left out', async () => {
    const request = await createRequest(valid);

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
  ])("rejects %s and stores nothing", async (_, input) => {
    // Invalid on purpose: these inputs bypass the input type, as untrusted data does.
    await expect(createRequest(input as never)).rejects.toThrow(ZodError);
    expect(await listRequests()).toEqual([]);
  });

  it("names the invalid field in the error", () => {
    const result = NewRequestSchema.safeParse({ ...valid, team: "marketing" });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["team"]);
  });
});

describe("createRequest", () => {
  it("returns the stored request with an id and a creation date", async () => {
    const request = await createRequest(valid);

    expect(WorkRequestSchema.parse(request)).toEqual(request);
    expect(request.createdAt).toBeInstanceOf(Date);
    expect(await listRequests()).toEqual([request]);
  });

  it("starts every request as open", async () => {
    expect((await createRequest(valid)).status).toBe("open");
  });

  it("gives every request a different id", async () => {
    const first = await createRequest(valid);
    const second = await createRequest(valid);

    expect(first.id).not.toBe(second.id);
  });
});

describe("getRequest", () => {
  it("returns the request with the given id", async () => {
    await createRequest({ ...valid, title: "Other" });
    const request = await createRequest(valid);

    expect(await getRequest(request.id)).toEqual(request);
  });

  it("returns undefined for an unknown id", async () => {
    await createRequest(valid);

    expect(await getRequest(crypto.randomUUID())).toBeUndefined();
  });

  it("returns undefined for an id that is not a uuid, without asking the database", async () => {
    expect(await getRequest("not-a-request")).toBeUndefined();
  });
});

describe("listRequests", () => {
  it("returns an empty list when there are no requests", async () => {
    expect(await listRequests()).toEqual([]);
  });

  it("returns requests newest first", async () => {
    const first = await createRequest({ ...valid, title: "First" });
    const second = await createRequest({ ...valid, title: "Second" });

    expect((await listRequests()).map((r) => r.id)).toEqual([
      second.id,
      first.id,
    ]);
  });

  it("returns only the requests that match every filter, newest first", async () => {
    const designOpen = await createRequest({ ...valid, team: "design" });
    const designDone = await createRequest({ ...valid, team: "design" });
    await updateRequest(designDone.id, { status: "done" });
    const newerDesignOpen = await createRequest({ ...valid, team: "design" });
    await createRequest({ ...valid, team: "product" });

    const ids = async (filters: Parameters<typeof listRequests>[0]) =>
      (await listRequests(filters)).map((r) => r.id);

    expect(await ids({ team: "design" })).toEqual([
      newerDesignOpen.id,
      designDone.id,
      designOpen.id,
    ]);
    expect(await ids({ status: "done" })).toEqual([designDone.id]);
    expect(await ids({ team: "design", status: "open" })).toEqual([
      newerDesignOpen.id,
      designOpen.id,
    ]);
    expect(await ids({ team: "operations" })).toEqual([]);
    expect(await ids({})).toHaveLength(4);
  });
});

describe("updateRequest", () => {
  it("changes the status of that request only and returns it", async () => {
    const other = await createRequest(valid);
    const request = await createRequest(valid);

    expect(
      await updateRequest(request.id, { status: "in_progress" }),
    ).toMatchObject({ id: request.id, status: "in_progress" });
    expect((await getRequest(request.id))?.status).toBe("in_progress");
    expect((await getRequest(other.id))?.status).toBe("open");
  });

  it("keeps the other fields", async () => {
    const request = await createRequest({ ...valid, priority: "urgent" });

    await updateRequest(request.id, { status: "done" });

    expect(await getRequest(request.id)).toEqual({
      ...request,
      status: "done",
    });
  });

  it("returns undefined and changes nothing for an unknown id", async () => {
    await createRequest(valid);

    expect(
      await updateRequest(crypto.randomUUID(), { status: "done" }),
    ).toBeUndefined();
    expect(
      await updateRequest("not-a-request", { status: "done" }),
    ).toBeUndefined();
    expect(await countRequestsByStatus()).toEqual({
      open: 1,
      in_progress: 0,
      done: 0,
    });
  });

  it("rejects a status that does not exist, changing nothing", async () => {
    const request = await createRequest(valid);

    await expect(
      updateRequest(request.id, { status: "someday" as never }),
    ).rejects.toThrow(ZodError);
    expect((await getRequest(request.id))?.status).toBe("open");
  });
});

describe("countRequestsByStatus", () => {
  it("counts every status as 0 when there are no requests", async () => {
    expect(await countRequestsByStatus()).toEqual({
      open: 0,
      in_progress: 0,
      done: 0,
    });
  });

  it("counts the requests in each status", async () => {
    await createRequest(valid);
    await createRequest(valid);
    await updateRequest((await createRequest(valid)).id, { status: "done" });
    await updateRequest((await createRequest(valid)).id, {
      status: "in_progress",
    });

    expect(await countRequestsByStatus()).toEqual({
      open: 2,
      in_progress: 1,
      done: 1,
    });
  });
});

describe("rows from the database", () => {
  it("are parsed through WorkRequestSchema, so a bad row is never returned", async () => {
    await query(
      "INSERT INTO requests (id, title, team, priority) VALUES ($1, $2, $3, $4)",
      [crypto.randomUUID(), "Bad team", "marketing", "medium"],
    );

    await expect(listRequests()).rejects.toThrow(ZodError);
  });

  it("are shared by every copy of the module, since they live in the database", async () => {
    const request = await createRequest(valid);

    vi.resetModules();
    const fresh = await import("./requests");

    expect(await fresh.listRequests()).toEqual([request]);
  });
});
