import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  DEFAULTS,
  OverridesSchema,
  parseLevel,
  parseRoutes,
  resolve,
  SettingsSchema,
  TASKS,
  type Settings,
} from "./settings";

const none = { routes: null };

describe("content/defaults.json", () => {
  it("routes every task, and keeps a cached page an hour", () => {
    expect(Object.keys(DEFAULTS.routes)).toEqual([...TASKS]);
    expect(DEFAULTS.routes.chat).toEqual([
      "anthropic/small",
      "anthropic/large",
    ]);
    expect(DEFAULTS.routes.judge).toEqual([
      "anthropic/large",
      "anthropic/small",
    ]);
    expect(DEFAULTS.pageMaxAgeMs).toBe(60 * 60 * 1000);
  });

  it("keeps traces 90 days, cache reads, sync log entries, a document's original and a sheet 30, and a conversation 90", () => {
    expect(DEFAULTS.retention).toEqual({
      traces: 90,
      cacheReads: 30,
      syncLog: 30,
      documents: 30,
      sheets: 30,
      conversations: 90,
    });
  });

  it("is refused at load with a task left out, an unknown task, a bad route or an unknown field", () => {
    const defaults = JSON.parse(readFileSync("content/defaults.json", "utf8"));
    const { chat: _left, ...withoutChat } = defaults.routes;
    for (const [bad, message] of [
      [{ ...defaults, routes: withoutChat }, /routes\.chat/],
      [
        {
          ...defaults,
          routes: { ...defaults.routes, summarise: ["anthropic/small"] },
        },
        /summarise/,
      ],
      [
        {
          ...defaults,
          routes: { ...defaults.routes, chat: ["anthropic/medium"] },
        },
        /routes\.chat/,
      ],
      [
        {
          ...defaults,
          routes: {
            ...defaults.routes,
            chat: ["anthropic/small", "anthropic/small"],
          },
        },
        /named twice/,
      ],
      [{ ...defaults, theme: "dark" }, /theme/],
      [{ ...defaults, pageMaxAgeMs: -1 }, /pageMaxAgeMs/],
      [
        { ...defaults, retention: { ...defaults.retention, traces: 0 } },
        /retention\.traces/,
      ],
      [{ ...defaults, retention: { traces: 90 } }, /retention\.cacheReads/],
    ] as const) {
      expect(
        () => parseLevel(SettingsSchema, bad, "content/defaults.json"),
        JSON.stringify(bad),
      ).toThrow(message);
    }
    expect(() =>
      parseLevel(
        SettingsSchema,
        { routes: withoutChat },
        "content/defaults.json",
      ),
    ).toThrow(/^content\/defaults\.json is invalid/);
  });
});

describe("a customer's overrides", () => {
  it("may leave everything out, and refuse an unknown task, route or field", () => {
    expect(OverridesSchema.parse({})).toEqual({});
    for (const bad of [
      { routes: { summarise: ["anthropic/small"] } },
      { routes: { chat: ["openai/small"] } },
      { routes: { chat: [] } },
      { theme: "dark" },
    ]) {
      expect(OverridesSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });
});

describe("resolve: the precedence, level by level", () => {
  const defaults: Settings = DEFAULTS;

  it("level 1: the defaults alone", () => {
    expect(resolve(defaults, {}, none)).toEqual(defaults);
  });

  it("level 2: a customer's value replaces the default's, field by field", () => {
    const settings = resolve(
      defaults,
      { routes: { chat: ["anthropic/large", "anthropic/small"] } },
      none,
    );
    expect(settings.routes.chat).toEqual([
      "anthropic/large",
      "anthropic/small",
    ]);
    // The fields and tasks it leaves out keep the defaults'.
    expect(settings.routes.generate).toEqual(defaults.routes.generate);
    expect(settings.pageMaxAgeMs).toBe(defaults.pageMaxAgeMs);
    expect(resolve(defaults, { pageMaxAgeMs: 5 * 60 * 1000 }, none)).toEqual({
      ...defaults,
      pageMaxAgeMs: 5 * 60 * 1000,
    });
    // A retention window a customer shortens replaces the default's; the rest stay.
    expect(
      resolve(defaults, { retention: { traces: 7 } }, none).retention,
    ).toEqual({ ...defaults.retention, traces: 7 });
    // A chain replaces the default's whole, so a customer can drop a route.
    expect(
      resolve(defaults, { routes: { chat: ["anthropic/large"] } }, none).routes
        .chat,
    ).toEqual(["anthropic/large"]);
  });

  it("level 3: a ROUTES route goes first among the models its task tries, over the customer's", () => {
    const customer = {
      routes: { chat: ["anthropic/large", "anthropic/small"] },
    } as const;
    const settings = resolve(defaults, customer, {
      routes: "chat=anthropic/small, judge=anthropic/small",
    });
    expect(settings.routes.chat).toEqual([
      "anthropic/small",
      "anthropic/large",
    ]);
    expect(settings.routes.judge).toEqual([
      "anthropic/small",
      "anthropic/large",
    ]);
    expect(settings.routes.generate).toEqual(defaults.routes.generate);
    // A route the customer left out of a chain is still put first.
    expect(
      resolve(
        defaults,
        { routes: { chat: ["anthropic/large"] } },
        {
          routes: "chat=anthropic/small",
        },
      ).routes.chat,
    ).toEqual(["anthropic/small", "anthropic/large"]);
  });

  it("keeps every route of a task once, and an override already first changes nothing", () => {
    const settings = resolve(
      defaults,
      {},
      {
        routes: "generate=anthropic/small judge=anthropic/small",
      },
    );
    for (const task of TASKS) {
      expect([...settings.routes[task]].sort()).toEqual(
        [...defaults.routes[task]].sort(),
      );
    }
    expect(
      resolve(defaults, {}, { routes: "generate=anthropic/large" }),
    ).toEqual(defaults);
  });

  it("throws for a malformed ROUTES, rather than ignoring it", () => {
    expect(() =>
      resolve(defaults, {}, { routes: "chat=anthropic/medium" }),
    ).toThrow('ROUTES has "chat=anthropic/medium"');
  });
});

describe("parseRoutes", () => {
  it("reads task=provider/size pairs, and an empty ROUTES is no override", () => {
    expect(parseRoutes(null)).toEqual({});
    expect(parseRoutes("")).toEqual({});
    expect(parseRoutes("  ")).toEqual({});
    expect(
      parseRoutes("generate=anthropic/small, judge=anthropic/large"),
    ).toEqual({ generate: "anthropic/small", judge: "anthropic/large" });
  });

  it("throws for a pair that names no task or no route, with the list of both", () => {
    for (const bad of [
      "chat=anthropic/medium",
      "nothing=anthropic/small",
      "chat",
      "chat=",
      "=anthropic/small",
      "chat=anthropic/small=more",
      "chat=openai/small",
      "Chat=anthropic/small",
    ]) {
      expect(() => parseRoutes(bad), bad).toThrow(
        "The tasks: chat, generate, research, investigate, summarize, extract, triage, read, judge, analyze. The routes: anthropic/small, anthropic/large.",
      );
    }
    expect(() => parseRoutes("chat=anthropic/medium")).toThrow(
      'ROUTES has "chat=anthropic/medium", which names no task or no route.',
    );
  });

  it("throws for a task named twice, rather than keeping either", () => {
    expect(() =>
      parseRoutes("chat=anthropic/large chat=anthropic/small"),
    ).toThrow('ROUTES has "chat=anthropic/small", a task named twice.');
  });
});

describe("phone", () => {
  it("has none by default, takes a customer's number in E.164 form, and refuses any other", () => {
    expect(DEFAULTS.phone).toBeNull();
    expect(resolve(DEFAULTS, { phone: "+15105550100" }, none).phone).toBe(
      "+15105550100",
    );
    expect(resolve(DEFAULTS, {}, none).phone).toBeNull();
    for (const phone of ["5105550100", "+1 510 555 0100", "+0105550100", ""]) {
      expect(OverridesSchema.safeParse({ phone }).success, phone).toBe(false);
    }
  });
});
