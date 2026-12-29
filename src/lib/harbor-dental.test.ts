import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// connection() needs a live Next.js request; outside one, stub it out.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => {}),
}));

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authorized: (await import("@/lib/fixtures/signed-in")).authorized,
}));

/**
 * The second caller, brought up from its files alone: the modules are loaded fresh under
 * CUSTOMER=harbor-dental, as a deployment built for it reads them, and everything a
 * customer sets is checked in one go.
 */
describe("CUSTOMER=harbor-dental", () => {
  beforeAll(() => {
    vi.resetModules();
    vi.stubEnv("CUSTOMER", "harbor-dental");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("serves Harbor Dental's assistant, teams, prompt, rules and chat route", async () => {
    const { customer } = await import("./customer");
    const { TEAMS, TEAM_LABELS, NewRequestSchema } = await import("./requests");
    const { systemPromptFor } = await import("./system-prompt");
    const { modelIdFor, routes } = await import("./routing");
    const { applyRules, rules } = await import("./rules");
    const { SITE_NAME } = await import("./metadata");

    // The name, on every page's metadata.
    expect(customer.name).toBe("Harbor Dental");
    expect(customer.assistant).toBe("Molar");
    expect(SITE_NAME).toBe("Molar");

    // The teams, on the request form and in the schemas the server checks.
    expect(TEAMS).toEqual(["reception", "clinical", "billing", "office"]);
    expect(TEAM_LABELS.billing).toBe("Billing");
    const request = { title: "The autoclave is leaking", priority: "high" };
    expect(NewRequestSchema.parse({ ...request, team: "clinical" }).team).toBe(
      "clinical",
    );
    expect(
      NewRequestSchema.safeParse({ ...request, team: "engineering" }).success,
    ).toBe(false);

    // The prompt.
    const prompt = systemPromptFor(customer);
    expect(prompt).toMatch(/^You are Molar, the internal assistant/);
    expect(prompt).toContain("Harbor Dental");
    expect(prompt).not.toContain("Fieldstone");
    expect(prompt).not.toContain("WorkBot");

    // The overridden chat route: the large model first, the rest from the defaults.
    expect(routes().chat).toEqual(["anthropic/large", "anthropic/small"]);
    expect(modelIdFor("chat")).toBe("claude-sonnet-5-5");
    expect(routes().triage).toEqual(["anthropic/small", "anthropic/large"]);

    // The product's rules, then its own, which route to its teams.
    expect(rules.map((rule) => rule.id)).toEqual([
      "phone-e164",
      "company-from-email",
      "route-billing",
      "route-clinical",
      "flag-large-invoice",
    ]);
    expect(
      applyRules("ticket", { title: "Insurance claim rejected" }).record.team,
    ).toBe("billing");
  });

  it("refuses, before the database, a request for a team Harbor Dental doesn't have", async () => {
    const { POST } = await import("@/app/api/requests/route");
    const post = (team: string) =>
      POST(
        new Request("http://localhost/api/requests", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ title: "The chair is stuck", team }),
        }),
      );
    // Fieldstone Supply's team is no team here.
    const refused = await post("engineering");
    expect(refused.status).toBe(400);
    const body = (await refused.json()) as { issues: { path: string[] }[] };
    expect(body.issues.map((issue) => issue.path)).toEqual([["team"]]);
    expect((await post("clinical")).status).toBe(201);
  });
});
