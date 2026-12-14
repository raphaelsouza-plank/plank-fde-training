import { describe, expect, it } from "vitest";

import { MAX_LINES, readPolicy, searchKnowledgeBase } from "./knowledge-tools";
import { parsePolicy } from "./policies";
import { runTool } from "./providers";

const policy = (slug: string, title: string, body: string) =>
  parsePolicy(
    slug,
    `---\ntitle: ${title}\nsummary: About ${title}.\nowner: finance\nupdated: 2026-11-02\n---\n\n${body}\n`,
  );

const POLICIES = [
  policy("travel", "Travel", "Hotels are covered up to $200 a night."),
  policy("refunds", "Refunds", "Support agents approve refunds up to $200."),
];

describe("searchKnowledgeBase", () => {
  it("lists the matching policies, best first, with their slug and matching lines", async () => {
    const search = searchKnowledgeBase(POLICIES);

    expect(search.name).toBe("search_knowledge_base");
    expect(await search.run({ query: "hotels night" })).toBe(
      "travel: Travel (score 1)\n  Hotels are covered up to $200 a night.",
    );
  });

  it("says so, and suggests other words, when nothing matches", async () => {
    expect(await searchKnowledgeBase(POLICIES).run({ query: "parking" })).toBe(
      "No policy mentions those words. Try other words.",
    );
  });

  it("shows at most 10 lines of a policy", async () => {
    const long = policy(
      "long",
      "Long",
      Array.from({ length: 15 }, (_, i) => `Line ${i} about hotels.`).join(
        "\n",
      ),
    );
    const result = await searchKnowledgeBase([long]).run({ query: "hotels" });
    expect(result.split("\n")).toHaveLength(1 + MAX_LINES);
  });

  it("reads the policies in content/knowledge/policies when given none", async () => {
    const result = await searchKnowledgeBase().run({ query: "refund" });
    expect(result).toMatch(/^refunds: Refunds/);
  });
});

describe("readPolicy", () => {
  it("returns a policy in full, by its slug", async () => {
    const read = readPolicy(POLICIES);

    expect(read.name).toBe("read_policy");
    expect(await read.run({ slug: "travel" })).toBe(
      "# Travel\n\nHotels are covered up to $200 a night.",
    );
  });

  it("comes back as an error result for an unknown slug, naming where to find one", async () => {
    const call = await runTool([readPolicy(POLICIES)], "read_policy", {
      slug: "hotels",
    });

    expect(call).toMatchObject({
      isError: true,
      result:
        'read_policy failed: There is no policy "hotels". Use a slug from search_knowledge_base.',
    });
  });

  it("rejects an empty slug before it runs", async () => {
    const call = await runTool([readPolicy(POLICIES)], "read_policy", {
      slug: "  ",
    });
    expect(call.isError).toBe(true);
    expect(call.result).toMatch(/^Invalid input for read_policy/);
  });
});
