import { existsSync, readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { ANTHROPIC_MODELS } from "@/lib/providers";
import { SCHEMA } from "@/lib/schema";

/**
 * docs/design/brief-a.md is a design, not code, but its rules are checkable: money only
 * moves through the actor behind the refund policy's limit, every agent has its limits,
 * every workflow its ending, and every WorkBot part it reuses exists while every part it
 * marks "to build" doesn't yet.
 */
const DOC_PATH = "docs/design/brief-a.md";
const doc = readFileSync(DOC_PATH, "utf8");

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
    // Every whole-dollar amount but the daily cost estimate is the refund limit.
    // Every whole amount, in dollars or with a dollar sign, but the daily cost estimate is the refund limit.
    const flat = doc.replace(/\s+/g, " ");
    const stated = [
      ...flat.matchAll(
        /\$\s?(\d[\d,]*)|(?<![\d.,])(\d[\d,]*) (?:dollars|USD)(?! a day)/g,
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
        const source = paths
          .map((path) => readFileSync(path, "utf8"))
          .join("\n");
        if (paths.length)
          for (const name of identifiers)
            expect(exported(name, source), name).toBe(true);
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
