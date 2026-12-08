import { refresh } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { track } from "@/lib/analytics";
import { query } from "@/lib/db";

import { createRequest, getRequest } from "@/lib/requests";

import { changeStatus } from "./actions";

// refresh() only works inside a real Server Action request; record the calls instead.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

// Analytics is tested on its own; here, only which events the action records.
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

beforeEach(async () => {
  await query("DELETE FROM requests");
  vi.mocked(refresh).mockClear();
  vi.mocked(track).mockClear();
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

  it("records request_status_changed with the status before and after", async () => {
    const request = await stored();

    await changeStatus(request.id, "in_progress");

    expect(track).toHaveBeenCalledExactlyOnceWith("request_status_changed", {
      requestId: request.id,
      team: "engineering",
      priority: request.priority,
      previousStatus: "open",
      status: "in_progress",
    });
  });

  it.each([
    ["a status that does not exist", "archived", "real"],
    ["an unknown id", "done", "unknown"],
    ["an id that is not a uuid", "done", "not-a-uuid"],
  ])("records nothing for %s", async (_, status, which) => {
    const request = await stored();
    const id =
      which === "real"
        ? request.id
        : which === "unknown"
          ? crypto.randomUUID()
          : "not-an-id";

    await changeStatus(id, status);

    expect(track).not.toHaveBeenCalled();
  });
});
