import { existsSync, readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { ANTHROPIC_MODELS, costOf, priceOf } from "@/lib/providers";
import { SCHEMA } from "@/lib/schema";

/**
 * docs/design/brief-a.md is a design, not code, but its rules are checkable: money only
 * moves through the actor behind the refund policy's limit, every agent has its limits,
 * every workflow its ending, and every WorkBot part it reuses exists while every part it
 * marks "to build" doesn't yet.
 */
const DOC_PATH = "docs/design/brief-a.md";
const doc = readFileSync(DOC_PATH, "utf8");
/** The document with every run of whitespace as one space, so a sentence can wrap. */
const flat = doc.replace(/\s+/g, " ");

/** The refund limit, from the knowledge base's refund policy. */
const REFUND_LIMIT = Number(
  /up to \*\*\$(\d+)\*\*/.exec(
    readFileSync("content/knowledge/policies/refunds.md", "utf8"),
  )?.[1],
);

/** The text of the `##` or `###` section titled `title`, up to the next heading of its level or above. */
function section(title: string): string {
  const level = title.startsWith("### ") ? 3 : 2;
  const start = doc.indexOf(`\n${title}\n`);
  if (start < 0) throw new Error(`${DOC_PATH} has no "${title}" section`);
  const rest = doc.slice(start + title.length + 2);
  const end = rest.search(new RegExp(`\\n#{1,${level}} `));
  return end < 0 ? rest : rest.slice(0, end);
}

/** A Markdown table's body rows in `text`, as trimmed cells. */
function rows(text: string): string[][] {
  return text
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^\|\s*-/.test(line))
    .slice(1)
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim()),
    );
}

const AGENTS = ["triage", "resolver", "actor", "judge"] as const;
const agents = new Map(
  rows(section("### Agents")).map((cells) => [cells[0]!, cells]),
);
const tools = (agent: string) => agents.get(agent)?.[3] ?? "";
/** The tools an agent may have when it must not move money: none moves money or writes outside its proposal. */
const SAFE_TOOLS = new Set(["find", "cat", "lookup_order", "propose_refund"]);
/**
 * The tool names in an agent's cell, each item (split on ";") opening with its names in
 * backticks. "None" is no tools; an item without a backticked name throws, so a tool
 * can't hide from the money check by being written plainly.
 */
function toolNames(agent: string): string[] {
  if (tools(agent) === "None") return [];
  return tools(agent)
    .split(";")
    .flatMap((item) => {
      const names = /^\s*((?:`\w+`,?\s*)+)/.exec(item)?.[1];
      if (!names)
        throw new Error(
          `${agent}: "${item.trim()}" names no tool in backticks`,
        );
      return [...names.matchAll(/`(\w+)`/g)].map((match) => match[1]!);
    });
}

/** "6 steps, 0.02 dollars, 30 seconds" as numbers. */
function limitsOf(agent: string) {
  const match = /^(\d+) steps?, ([\d.]+) dollars, (\d+) seconds$/.exec(
    agents.get(agent)?.[4] ?? "",
  );
  if (!match)
    throw new Error(`${agent} has no "N steps, X dollars, T seconds"`);
  return {
    steps: Number(match[1]),
    dollars: Number(match[2]),
    seconds: Number(match[3]),
  };
}

const limits = new Map(AGENTS.map((agent) => [agent, limitsOf(agent)]));
const sum = (key: "seconds" | "dollars") =>
  AGENTS.reduce((total, agent) => total + limits.get(agent)![key], 0);

/** Every file under src/, read once, for the "to build" check. */
const sources = (readdirSync("src", { recursive: true }) as string[])
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => readFileSync(`src/${file}`, "utf8"))
  .join("\n");
const exported = (name: string, source: string) =>
  new RegExp(
    `export\\s+(async\\s+)?(function|const|let|class)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`,
  ).test(source);

/** The model every agent runs on: the cheapest in the price table, Haiku. */
const SMALL = ANTHROPIC_MODELS.reduce((cheapest, model) =>
  model.inputPrice < cheapest.inputPrice ? model : cheapest,
);
const number = (text: string) => Number(text.replaceAll(",", ""));
/** Every amount `pattern` captures in the document, as numbers. */
const amounts = (pattern: RegExp) =>
  [...flat.matchAll(pattern)].map((match) => number(match[1]!));

const proposal = section("## 2. Feature proposal");
const pitch = section("## 3. The pitch");

/** The cost table's assumptions, each row priced from the price table. */
const mix = rows(section("### The numbers, and what they assume")).map(
  ([tickets, share, model, calls, input, output, cost]) => {
    if (!priceOf(model!)) throw new Error(`${tickets}: unknown model ${model}`);
    const perCall = costOf(model!, {
      inputTokens: number(input!),
      outputTokens: number(output!),
    });
    return {
      tickets,
      model,
      calls: Number(calls),
      share: number(share!.replace("%", "")) / 100,
      computed: Number(calls) * perCall,
      stated: number(/^([\d.]+) dollars$/.exec(cost!)?.[1] ?? "NaN"),
    };
  },
);
const TICKETS_A_DAY = 10_000;
const PER_MINUTE = Math.round(TICKETS_A_DAY / (24 * 60));
/** The mix's average of a row's `key`, weighted by each row's share of tickets. */
const weighted = (key: "computed" | "calls") =>
  mix.reduce((total, row) => total + row.share * row[key], 0);
const perTicket = weighted("computed");
const perDay = perTicket * TICKETS_A_DAY;
/** Every whole "N dollars a day" not prefixed by "about": the budget, stated the same each time. */
const budgets = amounts(/(?<!about )(?<![\d.])(\d+) dollars a day/g);
const [budget] = budgets;

describe("docs/design/brief-a.md", () => {
  it("draws the 3 workflows and 4 agents as one Mermaid block", () => {
    const blocks = [...doc.matchAll(/```mermaid\n([\s\S]*?)```/g)];
    expect(blocks).toHaveLength(1);
    const diagram = blocks[0]![1]!;
    expect(diagram).toMatch(/^flowchart /);
    for (const part of [
      "Resolve",
      "Escalate",
      "Learn",
      ...AGENTS,
      "Help desk",
      "Payment provider",
    ])
      expect(diagram, part).toContain(part);
  });

  it("gives each of the 3 workflows its trigger, steps and what ends it", () => {
    const workflows = section("### Workflows");
    const parts = workflows.split(/^(?=\*\*\w+\*\* \((?:on|every) )/m).slice(1);
    expect(parts.map((part) => /^\*\*(\w+)/.exec(part)![1])).toEqual([
      "Resolve",
      "Escalate",
      "Learn",
    ]);
    for (const part of parts)
      expect(part.match(/^\*\*Ends:\*\* /gm), part.slice(0, 20)).toHaveLength(
        1,
      );
  });

  it("gives every agent a known model, its tools and its limits", () => {
    expect([...agents.keys()]).toEqual([...AGENTS]);
    const models = ANTHROPIC_MODELS.map((model) => model.id) as string[];
    for (const agent of AGENTS) {
      expect(models, agent).toContain(agents.get(agent)![2]);
      expect(tools(agent), agent).not.toBe("");
      expect(Object.values(limits.get(agent)!), agent).not.toContain(0);
    }
  });

  it("fits the worst path into the brief's minute, and states its cost cap", () => {
    expect(sum("seconds")).toBeLessThanOrEqual(60);
    expect(doc).toContain(
      `${AGENTS.map((agent) => limits.get(agent)!.seconds).join(" + ")} = ${sum("seconds")} seconds`,
    );
    expect(doc).toContain(
      `worst ticket at about ${sum("dollars").toFixed(3)} dollars`,
    );
  });

  it("gives only the actor tools that move money", () => {
    expect(toolNames("actor")).toContain("issue_refund");
    expect(toolNames("resolver")).toContain("propose_refund");
    for (const agent of AGENTS.filter((agent) => agent !== "actor"))
      for (const tool of toolNames(agent))
        expect(SAFE_TOOLS.has(tool), `${agent} has ${tool}`).toBe(true);
  });

  it("holds refunds to the refund policy's limit, with a person above it", () => {
    expect(REFUND_LIMIT).toBeGreaterThan(0);
    const guarded = section("### Where money is guarded");
    // Every whole amount, in dollars or with a dollar sign, is the refund limit; daily costs and the budget ("a day") are checked below.
    const stated = [
      ...flat.matchAll(
        /\$\s?(\d[\d,]*)|(?<![\d.,])(\d[\d,]*)(?: (?:dollars?|USD)\b|-dollar)(?! a day)/g,
      ),
    ].map((match) => Number((match[1] ?? match[2])!.replaceAll(",", "")));
    expect(stated.length).toBeGreaterThan(0);
    for (const amount of stated) expect(amount).toBe(REFUND_LIMIT);
    expect(guarded).toContain(
      `Above ${REFUND_LIMIT} dollars, it goes to escalate and waits for Finance`,
    );
    expect(guarded).toContain(
      "An approval counts only when a signed-in member of Finance gave it",
    );
    expect(guarded).toContain("idempotency key");
    expect(guarded).toContain(
      "it takes no arguments that name an order, an amount or an approval",
    );
  });

  it("names only WorkBot parts that exist, and marks the rest to build", () => {
    // Anywhere in the document, a src/ path that doesn't exist sits on a line marked to build.
    for (const line of doc.split("\n"))
      for (const [, path] of line.matchAll(/`(src\/[^`]+)`/g))
        if (!existsSync(path!))
          expect(line.toLowerCase(), path).toContain("to build");
    for (const [, choice, status] of rows(section("### Technology"))) {
      const names = [...choice!.matchAll(/`([^`]+)`/g)].map(
        (match) => match[1]!,
      );
      const paths = names.filter((name) => /^src\/.+\.tsx?$/.test(name));
      const identifiers = names.filter((name) => /^\w+$/.test(name));
      if (status === "Reuse" || status === "Adapt") {
        for (const path of paths) expect(existsSync(path), path).toBe(true);
        if (paths.length) {
          const source = paths
            .map((path) => readFileSync(path, "utf8"))
            .join("\n");
          for (const name of identifiers)
            expect(exported(name, source), name).toBe(true);
        }
      } else if (status === "To build") {
        for (const path of paths) expect(existsSync(path), path).toBe(false);
        for (const name of identifiers) {
          expect(exported(name, sources), name).toBe(false);
          expect(
            SCHEMA.some((statement) =>
              new RegExp(`TABLE\\s+(IF NOT EXISTS\\s+)?${name}\\b`, "i").test(
                statement,
              ),
            ),
            name,
          ).toBe(false);
        }
      } else {
        expect(status).toBe("Keep");
      }
    }
  });
});

describe("docs/design/brief-a.md, sections 2 and 3", () => {
  it("lists 5 features by impact and effort, the first 3 the MVP by week 3", () => {
    const LEVEL = { Low: 0, Medium: 1, High: 2 } as const;
    const level = (cell: string) => {
      const word = /^(Low|Medium|High):/.exec(cell)?.[1];
      if (!word) throw new Error(`"${cell}" opens with no Low, Medium or High`);
      return LEVEL[word as keyof typeof LEVEL];
    };
    const features = rows(section("### Features, by impact and effort")).map(
      ([, , impact, effort, lands, mvp]) => ({
        score: level(impact!) - level(effort!),
        week: Number(/^Week (\d+)$/.exec(lands!)?.[1]),
        mvp,
      }),
    );
    expect(features).toHaveLength(5);
    expect(features.map((feature) => feature.mvp)).toEqual([
      "Yes",
      "Yes",
      "Yes",
      "No",
      "No",
    ]);
    features.slice(1).forEach((feature, i) => {
      expect(feature.score).toBeLessThanOrEqual(features[i]!.score);
      expect(feature.week).toBeGreaterThanOrEqual(features[i]!.week);
    });
    for (const feature of features.slice(0, 3))
      expect(feature.week).toBeLessThanOrEqual(3);
  });

  it("promises only numbers it measures, and caveats the rest", () => {
    const promises = rows(section("### What we promise"));
    expect(promises.length).toBeGreaterThan(0);
    for (const [promise, target, measured] of promises) {
      // A target opens with its number: "95% of tickets…", "0 refunds…", not a date or a sample size.
      expect(target, promise).toMatch(/^\d/);
      expect(measured, promise).not.toBe("");
      // The automation rate is an outcome, never a promise.
      expect(`${promise} ${target}`.toLowerCase(), promise).not.toMatch(
        /automat/,
      );
    }
    const caveats = section("### What we caveat");
    for (const caveat of [
      "The rate ramps up kind by kind.",
      "The model is wrong sometimes.",
      "Refunds need rules.",
      "The knowledge base needs an owner.",
    ])
      expect(caveats).toContain(`**${caveat}**`);
  });

  it("pitches in 6 timed parts, the problem in the founder's numbers first and the ask last", () => {
    const script = rows(section("### The script"));
    expect(script).toHaveLength(6);
    const seconds = script.map(([, , time]) => Number(time));
    for (const time of seconds) expect(time).toBeGreaterThan(0);
    expect(pitch).toContain(
      `6 parts, ${seconds.reduce((a, b) => a + b)} seconds`,
    );
    expect(script[0]![1]).toBe("The problem");
    expect(script[0]![3]).toContain(
      `${TICKETS_A_DAY.toLocaleString("en-US")} tickets a day`,
    );
    expect(script[0]![3]).toContain(`about ${PER_MINUTE} a minute`);
    expect(script[5]![1]).toBe("The ask");
    const outcomes = new Map(
      rows(section("### Capabilities and outcomes")).map(
        ([capability, outcome]) => [capability, outcome],
      ),
    );
    expect(outcomes.get("Triage")).toMatch(/^Routing time/);
    expect(outcomes.get("Drafts")).toMatch(/^Agent time/);
    expect(outcomes.get("Confidence bar")).toMatch(/^Error rate/);
    const questions = [
      ...section("### Questions to expect").matchAll(/^\*\*(.+\?)\*\* \S/gm),
    ];
    expect(questions.length).toBeGreaterThanOrEqual(5);
  });

  it("tells a founder what week 3 brings, what it costs a day, what it refuses and what they provide", () => {
    const bottomLine = proposal.slice(0, proposal.indexOf("\n### "));
    const line = bottomLine.replace(/\s+/g, " ");
    expect(line).toContain("**In week 3**");
    expect(line).toContain(`about ${perDay.toFixed(1)} dollars a day`);
    expect(line).toContain(`budgeted at ${budget} dollars a day`);
    const refuses = section("### What it refuses to do alone");
    const provides = section("### What you provide");
    for (const list of [refuses, provides])
      expect(list.match(/^- /gm)?.length).toBeGreaterThanOrEqual(3);
    expect(refuses).toContain("week 1");
    expect(refuses).toContain(`above ${REFUND_LIMIT} dollars without Finance`);
  });

  it("computes every cost from its stated assumptions and the small model's price", () => {
    expect(mix.length).toBeGreaterThan(0);
    expect(mix.reduce((total, row) => total + row.share, 0)).toBeCloseTo(1);
    for (const row of mix) expect(row.stated).toBeCloseTo(row.computed, 9);
    const tickets = amounts(/about ([\d.]+) dollars a ticket/g);
    expect(tickets.length).toBeGreaterThan(0);
    for (const amount of tickets)
      expect(amount).toBe(Number(perTicket.toFixed(5)));
    const daily = amounts(/about ([\d.]+) dollars a day/g);
    expect(daily.length).toBeGreaterThan(0);
    for (const amount of daily) expect(amount).toBe(Number(perDay.toFixed(1)));
    for (const amount of budgets) expect(amount).toBe(budget);
    expect(budget).toBeGreaterThan(perDay);
    expect(flat).toContain(`\`ALERT_DAILY_DOLLARS\` set to ${budget}`);
    expect(flat).toContain(
      `about ${(budget! / perDay).toFixed(1)} times the estimate`,
    );
    expect(flat).toContain(
      `about ${(perDay * 2).toFixed(1)} dollars at ${(TICKETS_A_DAY * 2).toLocaleString("en-US")} a day`,
    );
    // The learn loop's sample rate is the one every "N% sample" or "slice" names, and its call count.
    const sample = /a random (\d+)% of the day's automatic replies/.exec(
      flat,
    )?.[1];
    expect(sample).toBeDefined();
    for (const [, rate] of flat.matchAll(/(\d+)% (?:sample|slice)/g))
      expect(rate).toBe(sample);
    expect(flat).toContain(
      `${((TICKETS_A_DAY * Number(sample)) / 100).toLocaleString("en-US")} calls`,
    );
  });

  it("states the prices and the mix as the code and the cost table have them", () => {
    expect(flat).toContain(
      `${SMALL.inputPrice.toFixed(2)} dollars per million input tokens, ${SMALL.outputPrice.toFixed(2)} per million output`,
    );
    // The next model up costs 20 times the small one's input price.
    const nextUp = Math.min(
      ...ANTHROPIC_MODELS.filter((model) => model !== SMALL).map(
        (model) => model.inputPrice,
      ),
    );
    expect(nextUp / SMALL.inputPrice).toBe(20);
    expect(flat).toContain(
      "about a twentieth of the next model up's price per call",
    );
    const complaints = mix.find(
      (row) => row.tickets === "Complaint or multi-issue",
    );
    expect(flat).toContain(
      `triage marks ${Math.round(complaints!.share * 100)}% of tickets`,
    );
  });

  it("covers the peaks with the concurrency limit and states the model calls they need", () => {
    expect(flat).toContain(`about ${PER_MINUTE} tickets a minute`);
    expect(flat).toContain(
      `${PER_MINUTE * 3} to ${PER_MINUTE * 5} tickets a minute`,
    );
    expect(
      Number(/at most (\d+) at once/.exec(flat)?.[1]),
    ).toBeGreaterThanOrEqual(PER_MINUTE * 5);
    const calls = weighted("calls");
    expect(flat).toContain(
      `${PER_MINUTE * 5} tickets a minute and ${calls.toFixed(1)} calls a ticket on average, that is about ${Math.round(PER_MINUTE * 5 * calls)} model calls a minute`,
    );
    // Doubled volume doubles the peaks, past the concurrency limit.
    expect(flat).toContain(
      `${PER_MINUTE * 2 * 3} to ${PER_MINUTE * 2 * 5} tickets a minute`,
    );
  });

  it("runs every agent on the small model and sends nothing before a kind earns its bar", () => {
    for (const agent of AGENTS)
      expect(agents.get(agent)![2], agent).toBe(SMALL.id);
    for (const row of mix) expect(row.model).toBe(SMALL.id);
    for (const model of ANTHROPIC_MODELS)
      if (model.id !== SMALL.id) expect(doc).not.toContain(model.id);
    expect(proposal).toContain("**Week 1: nothing sends.**");
    expect(flat).toContain(
      "Promising 80% automated on day one would mean sending replies the judge would fail.",
    );
    // The bar and its floor live in section 2 only; section 1's judge step defers to it.
    expect(proposal).toMatch(/never below \d/);
    const workflows = section("### Workflows");
    expect(workflows).toContain("the kind's confidence bar");
    expect(workflows).not.toMatch(/under \d/i);
  });
});
