import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PriorityBadge, StatusBadge, TeamBadge } from "./request-badges";

function badge(html: string) {
  const match = html.match(
    /data-slot="badge" data-variant="([a-z]+)"[^>]*>([^<]+)</,
  );
  return { variant: match?.[1], label: match?.[2] };
}

describe("request badges", () => {
  it("shows the team's label as an outline badge", () => {
    expect(
      badge(renderToStaticMarkup(<TeamBadge team="operations" />)),
    ).toEqual({
      variant: "outline",
      label: "Operations",
    });
  });

  it.each([
    ["urgent", "destructive", "Urgent"],
    ["high", "default", "High"],
    ["medium", "secondary", "Medium"],
    ["low", "outline", "Low"],
  ] as const)("shows %s priority as a %s badge", (priority, variant, label) => {
    expect(
      badge(renderToStaticMarkup(<PriorityBadge priority={priority} />)),
    ).toEqual({
      variant,
      label,
    });
  });

  it.each([
    ["open", "default", "Open"],
    ["in_progress", "secondary", "In progress"],
    ["done", "outline", "Done"],
  ] as const)("shows %s status as a %s badge", (status, variant, label) => {
    expect(
      badge(renderToStaticMarkup(<StatusBadge status={status} />)),
    ).toEqual({
      variant,
      label,
    });
  });
});
