import { refresh } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createRequest, getRequest } from "@/lib/requests";

import { changeStatus } from "./actions";

// refresh() only works inside a real Server Action request; record the calls instead.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

beforeEach(() => {
  delete (globalThis as { workbotRequests?: unknown }).workbotRequests;
  vi.mocked(refresh).mockClear();
});

function stored() {
  return createRequest({ title: "Fix the login page", team: "engineering" });
}

describe("changeStatus", () => {
  it("updates the request's status and refreshes the page", async () => {
    const request = stored();

    await changeStatus(request.id, "in_progress");

    expect(getRequest(request.id)?.status).toBe("in_progress");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("can move a request back to open", async () => {
    const request = stored();
    await changeStatus(request.id, "done");

    await changeStatus(request.id, "open");

    expect(getRequest(request.id)?.status).toBe("open");
  });

  it("ignores a status that does not exist", async () => {
    const request = stored();

    await changeStatus(request.id, "archived");

    expect(getRequest(request.id)?.status).toBe("open");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores an id that is not a uuid", async () => {
    stored();

    await expect(changeStatus("not-an-id", "done")).resolves.toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores an unknown id", async () => {
    const request = stored();

    await changeStatus(crypto.randomUUID(), "done");

    expect(getRequest(request.id)?.status).toBe("open");
    expect(refresh).not.toHaveBeenCalled();
  });
});
