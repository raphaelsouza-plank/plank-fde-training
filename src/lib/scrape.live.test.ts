/**
 * A real scrape, run only by `pnpm test:live` (only this one: `pnpm test:live -t
 * scrape`). The provider's small model, Claude Haiku 5.5, reads the first 2 pages of
 * Hacker News: each holds 30 stories, so more than 30 proves the scraper followed the
 * "More" link. It reads the site's robots.txt first and honours its Crawl-delay (30
 * seconds) between the 2 pages. It needs ANTHROPIC_API_KEY in `.env.local` and spends the
 * key owner's credit: 2 calls, about $0.002, and at most about $0.005 (12,000 characters
 * in and 4,000 output tokens a page). The Claude CLI has no AI SDK adapter, so it is
 * skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { modelFor } from "./routing";
import { scrape, type ScrapedPage } from "./scrape";

const viaCli = process.env.LIVE_PROVIDER === "claude";

/** One story, as the page writes it: few fields, so the answer stays short. */
const StorySchema = z.object({
  title: z.string().describe("The story's title, exactly as written"),
  points: z
    .string()
    .nullable()
    .describe('Its score as written, such as "123 points"'),
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("scrape Hacker News", () => {
  it("finds more than 30 stories across the first 2 pages", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");

    const pages: ScrapedPage[] = [];
    const stories = await scrape(
      "https://news.ycombinator.com/",
      StorySchema,
      modelFor("extract"),
      { pages: 2, onPage: (page) => pages.push(page) },
    );
    console.info(
      `scrape: ${stories.length} stories from ${JSON.stringify(pages, null, 2)}\nfirst: ${JSON.stringify(stories.slice(0, 3))}\nlast: ${JSON.stringify(stories.slice(-3))}`,
    );

    expect(pages).toHaveLength(2);
    expect(pages[1]!.url).toMatch(/^https:\/\/news\.ycombinator\.com\/.*p=2/);
    expect(stories.length).toBeGreaterThan(30);
  });
});
