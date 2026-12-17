import { InngestTestEngine } from "@inngest/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { listNotifications } from "@/lib/notify";

import { alertsFor, OPS, watch } from "./watch";

beforeEach(async () => {
  await query("DELETE FROM traces");
  await query("DELETE FROM notifications");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** One model call, `hours` ago. */
async function trace({
  ok = true,
  dollars = 0.01,
  hours = 0,
}: { ok?: boolean; dollars?: number; hours?: number } = {}) {
  await query(
    `INSERT INTO traces (time, tenant, name, prompt, model, input, output, cached,
       dollars, ms, ok, error)
     VALUES (now() - make_interval(secs => $1 * 3600), 'visitor', 'chat',
       'workbot/system@1', 'claude-haiku-5-5', 100, 20, 0, $2, 500, $3, $4)`,
    [hours, dollars, ok, ok ? null : "overloaded"],
  );
}

/** 11 calls in the last hour, 2 of them failed (18%), $6.00 in all. */
async function failingAndSpending() {
  for (let n = 0; n < 9; n++) await trace({ dollars: 0.5 });
  await trace({ ok: false, dollars: 0.5 });
  await trace({ ok: false, dollars: 1 });
}

/** Runs the watch as its on-demand event would, and the steps it ran. */
async function run() {
  const { result, ctx } = await new InngestTestEngine({
    function: watch,
  }).execute({ events: [{ name: "watch/requested", data: {} }] });
  const steps = (
    ctx.step.run as unknown as { mock: { calls: [string][] } }
  ).mock.calls.map(([id]) => id);
  return { result, steps };
}

describe("watch", () => {
  it("seeds 11 traces and sends 2 alerts: 2 of 11 calls failed, and $6.00 spent", async () => {
    await failingAndSpending();

    const { result, steps } = await run();

    expect(result).toEqual({ alerts: 2 });
    expect(steps).toEqual(["check", "alert-1", "alert-2"]);
    expect(await listNotifications(OPS)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message:
            "2 of 11 model calls failed in the last hour (18%, over 10%).",
          link: "/admin/traces#failures",
        }),
        expect.objectContaining({
          message:
            "Model calls cost $6.00 in the last day, over the $5.00 limit (ALERT_DAILY_DOLLARS).",
          link: "/admin/traces#spend",
        }),
      ]),
    );
    expect(await listNotifications()).toHaveLength(2);
  });

  it("doesn't send the same alerts again within their window", async () => {
    await failingAndSpending();
    await run();

    const again = await run();

    expect(again.result).toEqual({ alerts: 0 });
    expect(again.steps).toEqual(["check"]);
    expect(await listNotifications()).toHaveLength(2);
  });

  it.each([
    [58, 1],
    [30, 0],
  ])(
    "sends a failure alert sent %d minutes ago again only past its hour (%d)",
    async (minutes, alerts) => {
      for (let n = 0; n < 8; n++) await trace();
      await trace({ ok: false });
      await trace({ ok: false });
      await query(
        `INSERT INTO notifications (id, recipient, message, link, created_at)
         VALUES ($1, 'ops', 'Earlier alert', '/admin/traces#failures',
           now() - make_interval(mins => $2))`,
        [crypto.randomUUID(), minutes],
      );

      expect((await run()).result).toEqual({ alerts });
    },
  );

  it("sends nothing for calls outside their window", async () => {
    // Failures 2 hours ago don't count for the hour; spend 25 hours ago not for the day.
    for (let n = 0; n < 10; n++) await trace({ ok: false, hours: 2 });
    await trace({ dollars: 6, hours: 25 });

    expect((await run()).result).toEqual({ alerts: 0 });
    expect(await listNotifications()).toHaveLength(0);
  });

  it("reads the spend limit from ALERT_DAILY_DOLLARS", async () => {
    vi.stubEnv("ALERT_DAILY_DOLLARS", "1");
    await trace({ dollars: 1.5 });

    expect((await run()).result).toEqual({ alerts: 1 });
    expect((await listNotifications(OPS))[0]!.message).toBe(
      "Model calls cost $1.50 in the last day, over the $1.00 limit (ALERT_DAILY_DOLLARS).",
    );
  });
});

describe("alertsFor", () => {
  const quiet = { calls: 0, errors: 0 };

  it.each([
    ["exactly 10% of 10 calls", { calls: 10, errors: 1 }, 0],
    ["2 of 9 calls, under the minimum", { calls: 9, errors: 2 }, 0],
    ["2 of 10 calls", { calls: 10, errors: 2 }, 1],
    ["2 of 19 calls, just over 10%", { calls: 19, errors: 2 }, 1],
  ])("alerts on failures only past the threshold: %s", (_, hour, alerts) => {
    expect(alertsFor(hour, { dollars: 0 }, 5)).toHaveLength(alerts);
  });

  it.each([
    [5, 0],
    [5.01, 1],
  ])(
    "alerts on a day's spend of $%d only over the limit",
    (dollars, alerts) => {
      expect(alertsFor(quiet, { dollars }, 5)).toHaveLength(alerts);
    },
  );
});

describe("an invalid ALERT_DAILY_DOLLARS", () => {
  it("fails the watch's check on an invalid value, sending nothing", async () => {
    vi.stubEnv("ALERT_DAILY_DOLLARS", "abc");
    await trace({ dollars: 9 });
    const { error } = await new InngestTestEngine({ function: watch }).execute({
      events: [{ name: "watch/requested", data: {} }],
    });
    expect(JSON.stringify(error)).toMatch(/Invalid ALERT_DAILY_DOLLARS/);
    expect(await listNotifications()).toHaveLength(0);
  });
});
