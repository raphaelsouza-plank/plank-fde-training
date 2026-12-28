import { InngestTestEngine } from "@inngest/test";
import { beforeEach, describe, expect, it } from "vitest";

import { query } from "@/lib/db";
import { receive, updateItem } from "@/lib/inbox";
import { listNotifications } from "@/lib/notify";
import { createRequest } from "@/lib/requests";

import { reminders } from "./reminders";

beforeEach(async () => {
  await query("DELETE FROM documents");
  await query("DELETE FROM inbox");
  await query("DELETE FROM notifications");
  await query("DELETE FROM requests");
});

const INVOICE = {
  vendor: "Acme Supplies Co.",
  vendorEmail: null,
  vendorPhone: null,
  number: "INV-4471",
  issueDate: "2026-12-01",
  dueDate: "2026-12-31",
  currency: "USD",
  lines: [],
  subtotal: 1436.44,
  tax: 114.91,
  total: 1551.35,
  terms: "Net 30",
};

/** An invoice awaiting review, its wait backdated by `hours`. */
async function awaitingReview(
  name: string,
  hours: number,
  record: Record<string, unknown> = INVOICE,
) {
  const item = await receive({
    name,
    mediaType: "application/pdf",
    bytes: new Uint8Array([1, 2, 3]),
    uploadedBy: "admin",
  });
  await updateItem(item.id, {
    status: "awaiting_review",
    kind: "invoice",
    record,
    review: ["total"],
  });
  await query(
    "UPDATE inbox SET updated_at = now() - make_interval(hours => $2) WHERE id = $1",
    [item.id, hours],
  );
  return item;
}

/** An open request, its creation backdated by `days`. */
async function openRequest(title: string, days: number, team = "operations") {
  const request = await createRequest({ title, team: team as "operations" });
  await query(
    "UPDATE requests SET created_at = now() - make_interval(days => $2) WHERE id = $1",
    [request.id, days],
  );
  return request;
}

describe("reminders", () => {
  it("nudges the reviewers of each review waiting over a day, and checks in on each request open over a week", async () => {
    const old = await awaitingReview("old.pdf", 30);
    await awaitingReview("fresh.pdf", 2);
    const stale = await openRequest("Fix the printer", 9, "operations");
    await openRequest("New laptop", 2);
    const done = await openRequest("Old but done", 20);
    await query("UPDATE requests SET status = 'done' WHERE id = $1", [done.id]);
    const t = new InngestTestEngine({ function: reminders });

    const { result, ctx } = await t.execute({
      events: [{ name: "reminders/requested", data: {} }],
    });

    expect(result).toEqual({ reminded: 1, checkedIn: 1 });
    const steps = (
      ctx.step.run as unknown as { mock: { calls: [string][] } }
    ).mock.calls.map(([id]) => id);
    expect(steps).toEqual([
      "find-waiting",
      `remind-${old.id}`,
      "find-stale",
      `check-in-${stale.id}`,
    ]);
    expect(await listNotifications("finance-reviewers")).toMatchObject([
      {
        message:
          'Reminder: "old.pdf" has waited over a day for review (check total).',
        link: `/admin/inbox#${old.id}`,
      },
    ]);
    expect(await listNotifications("operations")).toMatchObject([
      {
        message:
          'Checking in: "Fix the printer" has been open for over a week.',
        link: `/requests/${stale.id}`,
      },
    ]);
    expect(await listNotifications()).toHaveLength(2);
  });

  it("sends nothing when nothing has waited long enough", async () => {
    await awaitingReview("fresh.pdf", 23);
    await openRequest("New laptop", 6);
    const t = new InngestTestEngine({ function: reminders });

    const { result } = await t.execute({
      events: [{ name: "reminders/requested", data: {} }],
    });

    expect(result).toEqual({ reminded: 0, checkedIn: 0 });
    expect(await listNotifications()).toEqual([]);
  });

  it("doesn't nudge an item twice within 20 hours, so a manual run after the daily one adds nothing", async () => {
    await awaitingReview("old.pdf", 30);
    await openRequest("Fix the printer", 9);
    // A fresh engine per run: one engine replays its earlier steps' results.
    const run = () =>
      new InngestTestEngine({ function: reminders }).execute({
        events: [{ name: "reminders/requested", data: {} }],
      });

    expect((await run()).result).toEqual({ reminded: 1, checkedIn: 1 });
    expect((await run()).result).toEqual({ reminded: 0, checkedIn: 0 });
    expect(await listNotifications()).toHaveLength(2);
  });

  it("still reminds about a document whose record can't make a request, sending it to operations", async () => {
    const odd = await awaitingReview("odd.pdf", 30, { vendor: 7 });
    const fine = await awaitingReview("fine.pdf", 30);
    const t = new InngestTestEngine({ function: reminders });

    const { result } = await t.execute({
      events: [{ name: "reminders/requested", data: {} }],
    });

    expect(result).toEqual({ reminded: 2, checkedIn: 0 });
    expect(
      (await listNotifications("operations-reviewers")).map((n) => n.link),
    ).toEqual([`/admin/inbox#${odd.id}`]);
    expect(
      (await listNotifications("finance-reviewers")).map((n) => n.link),
    ).toEqual([`/admin/inbox#${fine.id}`]);
  });

  it("runs every morning at 9 and on reminders/requested", () => {
    expect(reminders.opts.triggers).toEqual([
      { cron: "0 9 * * *" },
      expect.objectContaining({ name: "reminders/requested" }),
    ]);
  });
});
