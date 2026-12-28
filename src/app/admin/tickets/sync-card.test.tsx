import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SyncCard } from "./sync-card";

describe("SyncCard", () => {
  it("shows the size, the webhook lag beside the pull lag in seconds, and the reconciliation", () => {
    const html = renderToStaticMarkup(
      <SyncCard
        summary={{
          size: 1234,
          webhook_lag_s: 2.5,
          pull_lag_s: 410,
          reconciled_at: new Date("2026-12-28T03:00:12Z"),
          missed: 1,
          gone: 2,
        }}
      />,
    );
    expect(html).toContain(">Freshness</div>");
    expect(html).toMatch(/Tickets<\/dt><dd[^>]*>1,234<\/dd>/);
    expect(html).toMatch(
      /Webhook lag<\/dt><dd[^>]*>3 s<\/dd>.*Pull lag<\/dt><dd[^>]*>410 s<\/dd>/,
    );
    expect(html).toContain("Reconciled at 03:00 UTC: 1 missed, 2 gone.");
  });

  it("shows dashes and no reconciliation before any", () => {
    const html = renderToStaticMarkup(
      <SyncCard
        summary={{
          size: 0,
          webhook_lag_s: null,
          pull_lag_s: null,
          reconciled_at: null,
          missed: null,
          gone: null,
        }}
      />,
    );
    expect(html).toMatch(/Webhook lag<\/dt><dd[^>]*>—<\/dd>/);
    expect(html).toMatch(/Pull lag<\/dt><dd[^>]*>—<\/dd>/);
    expect(html).toContain("No reconciliation in the last day.");
  });
});
