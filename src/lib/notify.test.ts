import { beforeEach, describe, expect, it } from "vitest";

import { query } from "./db";
import { listNotifications, notify } from "./notify";

beforeEach(async () => {
  await query("DELETE FROM notifications");
});

describe("the outbox", () => {
  it("queues messages with their links, and lists them, oldest first, for everyone or one recipient", async () => {
    await notify("dana@acme.example", "Filed your invoice.", "/requests/1");
    await notify("finance-reviewers", "Check total on invoice.pdf.");

    expect(
      (await listNotifications()).map((n) => [n.recipient, n.message, n.link]),
    ).toEqual([
      ["dana@acme.example", "Filed your invoice.", "/requests/1"],
      ["finance-reviewers", "Check total on invoice.pdf.", null],
    ]);
    expect(await listNotifications("finance-reviewers")).toHaveLength(1);
  });
});
