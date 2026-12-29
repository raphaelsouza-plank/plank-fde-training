import { describe, expect, it } from "vitest";

import {
  CAT_LIMIT,
  customerSections,
  knowledgeTools,
  MAX_LINES,
  readPolicy,
  searchKnowledgeBase,
} from "./knowledge-tools";
import { actingAs, type Tool } from "./tool";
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

describe("knowledgeTools, over the indexed corpus", () => {
  // No embedder, so find searches by words; the first find builds the index.
  // Every section is for signed-in people: bound to a viewer, the lowest such role.
  const employee = actingAs("viewer", knowledgeTools(undefined, null));
  const customer = knowledgeTools(customerSections, null);
  const named = (tools: Tool[], name: string) =>
    tools.find((entry) => entry.name === name)!;

  it("are find, ls, cat and grep, each saying when to call it, find first", () => {
    expect(employee.map((entry) => entry.name)).toEqual([
      "find",
      "ls",
      "cat",
      "grep",
    ]);
    expect(named(employee, "find").description).toContain("Call it first");
    expect(named(employee, "find").description).toContain(
      "Then read the paths",
    );
    expect(named(employee, "cat").description).toContain(
      "Call it on the paths find returned",
    );
    expect(customerSections).toEqual(["faq", "policies"]);
  });

  it("find returns the 10 best chunks with their paths and scores", async () => {
    const text = await named(employee, "find").run({
      query: "Can a support agent approve a $250 refund alone?",
    });

    const results = text.split("\n").filter((line) => /^\d+\. /.test(line));
    expect(text).toMatch(/^Searched by words\./);
    expect(results).toHaveLength(10);
    for (const line of results) {
      expect(line).toMatch(/^\d+\. [a-z]+\/[a-z0-9-]+#.+ \(score [\d.]+\)$/);
    }
    expect(text).toContain("policies/refunds#");
  });

  it("find for a customer returns only faq and policies", async () => {
    const text = await named(customer, "find").run({
      query: "pension laptop refund",
    });
    const paths = [...text.matchAll(/^\d+\. ([a-z]+)\//gm)].map(
      ([, section]) => section,
    );
    expect(paths.length).toBeGreaterThan(0);
    for (const section of paths) expect(["faq", "policies"]).toContain(section);
  });

  it("ls lists the sections at the root, a section's documents, or a document's headings", async () => {
    const ls = named(employee, "ls");

    expect((await ls.run({})).split("\n")).toHaveLength(5);
    expect(await ls.run({ path: "faq" })).toContain(
      "faq/when-is-payday: When Is Payday?",
    );
    expect(await ls.run({ path: "policies/refunds" })).toContain(
      "#Refunds above the $200 limit",
    );
    expect(await named(customer, "ls").run({})).toBe(
      "policies/ (Policies, 9 documents)\nfaq/ (FAQ, 11 documents)",
    );
  });

  it("cat reads one heading by path#heading, or the whole document", async () => {
    const cat = named(customer, "cat");

    const section = await cat.run({
      path: "policies/refunds#Refunds above the $200 limit",
    });
    expect(section).toContain("## Refunds above the $200 limit");
    expect(section).toContain("needs approval from the Finance team");
    expect(section).not.toContain("## Purpose of the refunds policy");

    const whole = await cat.run({ path: "policies/refunds" });
    expect(whole).toMatch(/^policies\/refunds: Refunds \(owner finance/);
    expect(whole).toContain("## Purpose of the refunds policy");

    await expect(
      cat.run({ path: "policies/refunds#No such heading" }),
    ).rejects.toThrow('There is no heading "No such heading"');
  });

  it("cuts a whole document at 6,000 characters, pointing to path#heading", async () => {
    expect(CAT_LIMIT).toBe(6_000);
    // Every document today fits.
    for (const path of [
      "policies/refunds",
      "policies/travel",
      "people/pension",
    ]) {
      const text = await named(employee, "cat").run({ path });
      expect(text.length).toBeLessThanOrEqual(CAT_LIMIT);
      expect(text).not.toContain("[Cut at");
    }

    const short = actingAs("viewer", knowledgeTools(undefined, null, 200));
    const cut = await named(short, "cat").run({ path: "policies/refunds" });
    expect(cut.length).toBeLessThan(600);
    expect(cut).toContain(
      "[Cut at 200 characters. Read one part with cat policies/refunds#<heading>; its headings: Purpose of the refunds policy;",
    );
    // One heading isn't cut.
    expect(
      await named(short, "cat").run({
        path: "policies/refunds#Refunds above the $200 limit",
      }),
    ).not.toContain("[Cut at");
  });

  it("answers a path outside the allowed sections exactly as it answers a wrong path", async () => {
    const message = (path: string) =>
      `There is no document at "${path}". Use ls to see what exists, or find to search.`;

    // people/pension exists, but customers can't see the people section.
    await expect(
      named(customer, "cat").run({ path: "people/pension" }),
    ).rejects.toThrow(message("people/pension"));
    await expect(
      named(customer, "cat").run({ path: "people/no-such-document" }),
    ).rejects.toThrow(message("people/no-such-document"));
    await expect(named(customer, "ls").run({ path: "people" })).rejects.toThrow(
      message("people"),
    );
    await expect(
      named(customer, "grep").run({
        pattern: "pension",
        path: "people/pension",
      }),
    ).rejects.toThrow(message("people/pension"));
    // An employee reads it.
    expect(
      await named(employee, "cat").run({ path: "people/pension" }),
    ).toContain("Pension");
  });

  it("grep returns matching lines with their path and heading, capped at 30 lines", async () => {
    const grep = named(customer, "grep");

    const lines = (
      await grep.run({ pattern: "\\$200", path: "policies/refunds" })
    ).split("\n");
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatch(/^policies\/refunds#.+ \(line \d+\): .*\$200/);
    }

    const broad = (await named(employee, "grep").run({ pattern: "e" })).split(
      "\n",
    );
    expect(broad).toHaveLength(31);
    expect(broad.at(-1)).toMatch(
      /^…and \d+ or more more lines\. Narrow the pattern/,
    );
    // A customer's grep never shows lines from other sections.
    expect(await grep.run({ pattern: "pension" })).not.toMatch(
      /^(people|manuals|it)\//m,
    );
  });

  it("ls and grep accept the path spellings cat accepts", async () => {
    const ls = named(employee, "ls");
    const grep = named(employee, "grep");

    expect(await ls.run({ path: "faq/when-is-payday.md" })).toBe(
      await ls.run({ path: "faq/when-is-payday" }),
    );
    expect(
      await grep.run({ pattern: "payday", path: "/faq/when-is-payday/" }),
    ).toBe(await grep.run({ pattern: "payday", path: "faq/when-is-payday" }));
    await expect(
      named(customer, "grep").run({
        pattern: "payday",
        path: "/people/anything/",
      }),
    ).rejects.toThrow(/There is no document at/);
  });

  it("applies the schema's defaults through run, for every caller", async () => {
    // ls's path defaults to "": run parses its input, so {} lists the sections.
    expect(await named(employee, "ls").run({})).toContain("people/");
    await expect(
      named(employee, "find").run({ query: "   " }),
    ).rejects.toThrow();
  });
});
