import { refresh } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";

import { createRequest, getRequest } from "@/lib/requests";

import { changeStatus } from "./actions";

// refresh() only works inside a real Server Action request; record the calls instead.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

beforeEach(async () => {
  await query("DELETE FROM requests");
  vi.mocked(refresh).mockClear();
});

async function stored() {
  return createRequest({ title: "Fix the login page", team: "engineering" });
}

describe("changeStatus", () => {
  it("updates the request's status and refreshes the page", async () => {
    const request = await stored();

    await changeStatus(request.id, "in_progress");

    expect((await getRequest(request.id))?.status).toBe("in_progress");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("can move a request back to open", async () => {
    const request = await stored();
    await changeStatus(request.id, "done");

    await changeStatus(request.id, "open");

    expect((await getRequest(request.id))?.status).toBe("open");
  });

  it("ignores a status that does not exist", async () => {
    const request = await stored();

    await changeStatus(request.id, "archived");

    expect((await getRequest(request.id))?.status).toBe("open");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores an id that is not a uuid", async () => {
    await stored();

    await expect(changeStatus("not-an-id", "done")).resolves.toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores an unknown id", async () => {
    const request = await stored();

    await changeStatus(crypto.randomUUID(), "done");

    expect((await getRequest(request.id))?.status).toBe("open");
    expect(refresh).not.toHaveBeenCalled();
  });
});
