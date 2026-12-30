import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Email, Letter } from "./document-model";
import {
  customer,
  CustomerSchema,
  parseCustomer,
  type Customer,
  phrase,
  teamList,
} from "./customer";
import { systemPromptFor } from "./system-prompt";

const FIELDSTONE = "content/customers/fieldstone-supply.json";
const data = JSON.parse(readFileSync(FIELDSTONE, "utf8")) as Customer;

/** Another customer: two teams, its own name, every document filed to its own teams. */
const acme = {
  ...data,
  name: "Acme Robotics",
  description: "a maker of warehouse robots",
  assistant: "Robo",
  teams: [
    { id: "hardware", label: "Hardware", files: ["broken robots and parts."] },
    { id: "office", label: "Office", files: ["everything else."] },
  ],
  filing: {
    invoice: "office",
    complaint: "hardware",
    question: "hardware",
    email: "office",
    letter: "office",
    job_posting: "office",
    contract: "office",
    other: "office",
  },
};

/**
 * Loads `module` as it would be with `json` as the served customer's file: another
 * customer's deployment brings rules of its own, which name its own teams, so its rules
 * file holds none here.
 */
async function withCustomer<T>(json: unknown, module: string): Promise<T> {
  vi.resetModules();
  vi.doMock("node:fs", async (original) => {
    const fs = await original<typeof import("node:fs")>();
    const readFileSync = ((file: string, ...rest: [BufferEncoding]) => {
      if (String(file).endsWith(".rules")) return "";
      if (String(file).includes("content/customers/")) {
        return JSON.stringify(json);
      }
      return fs.readFileSync(file, ...rest);
    }) as typeof fs.readFileSync;
    return { ...fs, readFileSync, default: { ...fs, readFileSync } };
  });
  return (await import(module)) as T;
}

afterEach(() => {
  vi.doUnmock("node:fs");
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("content/customers/fieldstone-supply.json", () => {
  it("parses, as Fieldstone Supply with its six teams, its filing and its owners", () => {
    expect(customer.name).toBe("Fieldstone Supply");
    expect(customer.assistant).toBe("WorkBot");
    expect(customer.teams.map((team) => team.id)).toEqual([
      "engineering",
      "design",
      "product",
      "operations",
      "finance",
      "support",
    ]);
    expect(customer.filing.invoice).toBe("finance");
    expect(customer.owners.map((owner) => owner.id)).toContain("it");
    expect(teamList).toBe(
      "engineering, design, product, operations, finance and support",
    );
  });

  it("holds nothing secret: only the schema's keys, and no key, token or password", () => {
    expect(() =>
      CustomerSchema.parse({ ...data, apiKey: "sk-ant-123" }),
    ).toThrow();
    const text = readFileSync(FIELDSTONE, "utf8");
    expect(text).not.toMatch(/sk-|phx_|secret|password|token|postgres:\/\//i);
  });
});

describe("parseCustomer", () => {
  it("rejects a filing rule that names no team, naming the rule", () => {
    expect(() =>
      parseCustomer({ ...data, filing: { ...data.filing, letter: "legal" } }),
    ).toThrow(/filing\.letter names "legal", which is no team/);
  });

  it("rejects a team named twice", () => {
    const [first] = data.teams;
    expect(() =>
      parseCustomer({ ...data, teams: [...data.teams, first] }),
    ).toThrow(/The team "engineering" is named twice/);
  });

  it("rejects a team id that isn't lowercase a to z", () => {
    for (const id of ["Finance", "it-ops", "team1", ""]) {
      expect(() =>
        parseCustomer({
          ...data,
          teams: [...data.teams, { id, label: "X", files: ["x."] }],
        }),
      ).toThrow(/lowercase letters a to z/);
    }
  });

  it("rejects an owner named twice, and a customer with no teams", () => {
    expect(() =>
      parseCustomer({ ...data, owners: [...data.owners, data.owners[0]] }),
    ).toThrow(/The owner "finance" is named twice/);
    expect(() => parseCustomer({ ...data, teams: [] }, FIELDSTONE)).toThrow(
      /content\/customers\/fieldstone-supply\.json is invalid/,
    );
  });

  it("rejects a readable section that isn't one of the knowledge base's", () => {
    expect(() =>
      parseCustomer({ ...data, readableSections: ["faq", "policy"] }),
    ).toThrow(/readableSections/);
    expect(() =>
      parseCustomer({ ...data, readableSections: ["faq", "faq"] }),
    ).toThrow(/The section "faq" is named twice/);
  });

  it("accepts another customer", () => {
    expect(parseCustomer(acme).name).toBe("Acme Robotics");
  });
});

describe("WorkBot on an invalid customer file", () => {
  it("fails as the module loads, with no built-in fallback", async () => {
    await expect(
      withCustomer(
        { ...data, filing: { ...data.filing, invoice: "nobody" } },
        "./customer",
      ),
    ).rejects.toThrow(/filing\.invoice names "nobody"/);
    await expect(
      withCustomer({ ...data, teams: [] }, "./requests"),
    ).rejects.toThrow(/content\/customers\/fieldstone-supply\.json is invalid/);
  });

  it("fails on a setting that doesn't exist, a task that doesn't, or a route that doesn't", async () => {
    for (const [settings, message] of [
      [{ theme: "dark" }, /theme/],
      [{ routes: { summarise: ["anthropic/small"] } }, /summarise/],
      [{ routes: { chat: ["anthropic/medium"] } }, /routes\.chat/],
      [{ routes: { chat: [] } }, /routes\.chat/],
    ] as const) {
      await expect(
        withCustomer({ ...data, settings }, "./customer"),
        JSON.stringify(settings),
      ).rejects.toThrow(message);
    }
  });

  it("fails at load on a retention window longer than the default, or under a day, naming the file", async () => {
    for (const [retention, message] of [
      [{ traces: 91 }, /never lengthen it past the default 90 days/],
      [{ documents: 31 }, /never lengthen it past the default 30 days/],
      [{ syncLog: 0 }, /retention\.syncLog/],
      [{ cacheReads: 1.5 }, /retention\.cacheReads/],
      [{ inbox: 7 }, /inbox/],
    ] as const) {
      const error: Error = await withCustomer(
        { ...data, settings: { retention } },
        "./customer",
      ).then(
        () => new Error(`${JSON.stringify(retention)} loaded`),
        (thrown: Error) => thrown,
      );
      expect(error.message).toMatch(
        /content\/customers\/fieldstone-supply\.json is invalid/,
      );
      expect(error.message).toMatch(message);
    }
  });

  it("fails when CUSTOMER names no file, or a path outside content/customers", async () => {
    vi.resetModules();
    vi.stubEnv("CUSTOMER", "nobody");
    await expect(import("./customer")).rejects.toThrow(
      /content\/customers\/nobody\.json can't be read/,
    );
    vi.resetModules();
    vi.stubEnv("CUSTOMER", "../defaults");
    await expect(import("./customer")).rejects.toThrow(
      /CUSTOMER is "\.\.\/defaults"/,
    );
  });
});

describe("another customer", () => {
  it("gets a system prompt with its name and not Fieldstone Supply's", () => {
    const prompt = systemPromptFor(parseCustomer(acme));
    expect(prompt).toMatch(/^You are Robo, the internal assistant/);
    expect(prompt).toContain("Acme Robotics");
    expect(prompt).not.toContain("Fieldstone");
    expect(prompt).not.toContain("WorkBot");
  });

  it("gets its own teams in the request form and the triage, and rejects any other", async () => {
    const model = await withCustomer<typeof import("./requests")>(
      acme,
      "./requests",
    );
    expect(model.TEAMS).toEqual(["hardware", "office"]);
    expect(model.TEAM_LABELS).toEqual({
      hardware: "Hardware",
      office: "Office",
    });
    const request = {
      title: "A robot fell over",
      details: "In aisle 3.",
      priority: "high",
    };
    expect(
      model.NewRequestSchema.parse({ ...request, team: "hardware" }).team,
    ).toBe("hardware");
    expect(
      model.NewRequestSchema.safeParse({ ...request, team: "engineering" })
        .success,
    ).toBe(false);

    const { TriageSchema } = await import("./intake");
    const team = TriageSchema.shape.team;
    expect(team.description).toContain("hardware: broken robots and parts.");
    expect(team.description).not.toContain("engineering");
    expect(team.safeParse("support").success).toBe(false);
  });

  it("files each document to the team its filing names", async () => {
    const { toRequest } = await withCustomer<typeof import("./documents")>(
      acme,
      "./documents",
    );
    const email: Email = {
      from: "Dana Reyes <dana@acme.example>",
      to: ["help@acme.example"],
      subject: "Robot 7 is broken",
      intent: "complaint",
      actions: ["Send a technician"],
      urgency: "high",
    };
    const letter: Letter = {
      from: "Jordan Blake",
      to: "Acme Robotics",
      date: "2026-11-20",
      subject: "Lease renewal",
      summary: "The lease ends in March.",
      fields: [],
      requested: [],
    };
    expect(toRequest({ type: "email", data: email }).team).toBe("hardware");
    expect(
      toRequest({ type: "email", data: { ...email, intent: "update" } }).team,
    ).toBe("office");
    expect(toRequest({ type: "letter", data: letter }).team).toBe("office");
  });
});

describe("phrase", () => {
  it("joins words with commas and a final and", () => {
    expect(phrase(["a"])).toBe("a");
    expect(phrase(["a", "b"])).toBe("a and b");
    expect(phrase(["a", "b", "c"])).toBe("a, b and c");
  });
});
