import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { SIGNED_IN } from "@/lib/fixtures/signed-in";
import { remember } from "@/lib/memory";

import { MemorySettings } from "./memories";

// Who is signed in, set per test: the fixture's admin, or no one.
const signedIn = vi.hoisted(() => ({ yes: true }));
vi.mock("@/lib/require-user", async () => {
  const fixture = await import("@/lib/fixtures/signed-in");
  return {
    ...fixture,
    currentUser: async () => (signedIn.yes ? fixture.SIGNED_IN : null),
  };
});
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

const ANA = `user:${SIGNED_IN.id}`;

/** Renders the async server component to HTML. */
async function render(canForget = true) {
  return renderToStaticMarkup(await MemorySettings({ canForget }));
}

beforeEach(async () => {
  signedIn.yes = true;
  await query("DELETE FROM memories");
});

describe("MemorySettings", () => {
  it("shows the memories without a Forget button below admin", async () => {
    await remember(ANA, [
      { kind: "work", text: "The person works on the design team." },
    ]);
    const html = await render(false);
    expect(html).toContain("The person works on the design team.");
    expect(html).not.toContain("Forget");
  });

  it("lists the signed-in person's memories grouped by kind, with a Forget button each and Forget all", async () => {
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

  it("says there's nothing yet for someone with no memories", async () => {
    expect(await render()).toContain("doesn&#x27;t remember anything");
  });

  it("shows nobody's memories to a request without a signed-in person", async () => {
    signedIn.yes = false;
    await remember(ANA, [{ kind: "work", text: "The person is a designer." }]);
    const html = await render();
    expect(html).not.toContain("The person is a designer.");
    expect(html).not.toContain("Forget all");
  });
});
