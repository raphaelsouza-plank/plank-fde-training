import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { remember } from "@/lib/memory";

import { MemorySettings } from "./memories";

// The request's visitor cookie, set per test.
const visitor = vi.hoisted(() => ({ id: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "workbot_visitor" && visitor.id
        ? { name, value: visitor.id }
        : undefined,
  }),
}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

const ANA = "0b6b4b8e-3c1f-4d2a-9e5f-7a8b9c0d1e2f";

/** Renders the async server component to HTML. */
async function render(canForget = true) {
  return renderToStaticMarkup(await MemorySettings({ canForget }));
}

beforeEach(async () => {
  visitor.id = undefined;
  await query("DELETE FROM memories");
});

describe("MemorySettings", () => {
  it("shows the memories without a Forget button below admin", async () => {
    visitor.id = ANA;
    await remember(ANA, [
      { kind: "work", text: "The person works on the design team." },
    ]);
    const html = await render(false);
    expect(html).toContain("The person works on the design team.");
    expect(html).not.toContain("Forget");
  });

  it("lists the visitor's memories grouped by kind, with a Forget button each and Forget all", async () => {
    visitor.id = ANA;
    await remember(ANA, [
      { kind: "preference", text: "The person likes short answers." },
      { kind: "work", text: "The person works on the design team." },
      { kind: "work", text: "The person leads the brand project." },
    ]);

    const html = await render();

    expect(html).toContain(">Your work</h3>");
    expect(html).toContain(">Your preferences</h3>");
    expect(html).not.toContain("About you");
    // Work comes before preferences, in the kinds' order.
    expect(html.indexOf("Your work")).toBeLessThan(
      html.indexOf("Your preferences"),
    );
    for (const text of [
      "The person likes short answers.",
      "The person works on the design team.",
      "The person leads the brand project.",
    ]) {
      expect(html).toContain(`aria-label="Forget: ${text}"`);
    }
    expect(html.match(/>Forget<\/button>/g)).toHaveLength(3);
    expect(html).toContain(">Forget all</button>");
  });

  it("says there's nothing yet for a visitor with no memories", async () => {
    visitor.id = ANA;
    expect(await render()).toContain("doesn&#x27;t remember anything");
  });

  it("shows nobody's memories to a request without a visitor id", async () => {
    await remember(ANA, [{ kind: "work", text: "The person is a designer." }]);
    const html = await render();
    expect(html).not.toContain("The person is a designer.");
    expect(html).not.toContain("Forget all");
  });
});
