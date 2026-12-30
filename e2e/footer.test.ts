import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("site footer (production build)", () => {
  // Pages that need a session stream in after the footer (each signed-in section's
  // loading.tsx), so the order in the HTML is checked on pages that don't.
  it.each(["/", "/policies", "/missing-page"])(
    "appears after the page content on %s",
    async (path) => {
      const html = await (await fetch(`${BASE_URL}${path}`)).text();

      expect(html).toContain('<nav aria-label="Footer">');
      expect(html.indexOf("<footer")).toBeGreaterThan(html.indexOf("</main>"));
      // Outside Vercel there is no commit SHA, and next start runs in production.
      expect(html).toContain("Build local · production");
    },
  );
});
