import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import nextConfig from "../../next.config";
import { REVIEW_TIMEOUT, STEP_RETRIES } from "@/inngest/document-approval";
import { DEFAULT_LIMITS } from "@/lib/agent";
import { BROWSE_MAX_OUTPUT_TOKENS, BROWSE_MAX_STEPS } from "@/lib/browse";
import { CHAT_MAX_OUTPUT_TOKENS } from "@/lib/chat";
import { CHAT_BURST, CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { DEFAULT_ALERT_DAILY_DOLLARS } from "@/lib/config";
import { CONTEXT_BUDGET, SUMMARY_MAX_OUTPUT_TOKENS } from "@/lib/context";
import { EXPLAINER_LIMITS, MAX_REVISIONS } from "@/lib/explainer";
import {
  CLASSIFY_MAX_OUTPUT_TOKENS,
  EXTRACT_MAX_OUTPUT_TOKENS,
  REVIEW_THRESHOLD,
} from "@/lib/extract";
import { GENERATE_MAX_OUTPUT_TOKENS } from "@/lib/generate";
import { MAX_UPLOAD_FILES } from "@/lib/inbox";
import { TRIAGE_MAX_OUTPUT_TOKENS } from "@/lib/intake";
import { BROWSE_SITE_STEPS, INVESTIGATION_LIMITS } from "@/lib/investigate";
import {
  EXTRACTION_MAX_OUTPUT_TOKENS,
  MAX_NEW_MEMORIES,
  MAX_MEMORIES_IN_NOTE,
} from "@/lib/memory";
import { DESCRIBE_BATCH, DESCRIBE_MAX_OUTPUT_TOKENS } from "@/lib/video";
import { LINE_MAX_OUTPUT_TOKENS } from "@/lib/voice";
import {
  ANTHROPIC_MODELS,
  CACHE_WRITE_RATE,
  MAX_RETRIES,
  MAX_TOOL_ROUNDS,
  priceOf,
} from "@/lib/providers";
import { modelIdFor, type Task } from "@/lib/routing";
import { SCHEMA, tablesOf } from "@/lib/schema";
import { ROLES } from "@/lib/sign-in";
import { toolsFor } from "@/lib/tools";

/**
 * docs/architecture.md states numbers that live in the code: these tests fail when one
 * changes and the document doesn't, so the page stays a source a reviewer can trust.
 */
const DOC_PATH = "docs/architecture.md";
const doc = readFileSync(DOC_PATH, "utf8");

/** The text of the `##` or `###` section titled `title`, up to the next heading of its level or above. */
function section(title: string): string {
  const level = title.startsWith("### ") ? 3 : 2;
  const start = doc.indexOf(`\n${title}\n`);
  if (start < 0) throw new Error(`${DOC_PATH} has no "${title}" section`);
  const rest = doc.slice(start + title.length + 2);
  const end = rest.search(new RegExp(`\\n#{1,${level}} `));
  return end < 0 ? rest : rest.slice(0, end);
}

/** Text matched literally inside a RegExp. */
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A whole-word, case-insensitive match. */
function mentions(text: string, phrase: string): boolean {
  return new RegExp(`(^|[^\\w])${escape(phrase)}([^\\w]|$)`, "i").test(text);
}

/** The line of a Markdown table in `text` whose first cell starts with `name`, or "". */
const row = (text: string, name: string) =>
  text.split("\n").find((line) => line.startsWith(`| ${name}`)) ?? "";

/** 4000 as "4,000": a count as the document writes it. */
const num = (count: number) => count.toLocaleString("en-US");

/** 0.1 as "0.10", 2 as "2": dollars as the document writes them. */
const price = (dollars: number) =>
  Number.isInteger(dollars) ? String(dollars) : dollars.toFixed(2);

describe("docs/architecture.md", () => {
  it("draws the system as a Mermaid block with every part the issue names", () => {
    const blocks = [...doc.matchAll(/```mermaid\n([\s\S]*?)```/g)];
    expect(blocks).toHaveLength(1);
    const diagram = blocks[0]![1]!;
    expect(diagram).toMatch(/^flowchart /);
    for (const part of [
      "Web app",
      "Terminal",
      "API clients",
      "WorkBot app",
      "Inngest Cloud",
      "Postgres",
      "Anthropic API",
      "Voyage AI",
      "Brave Search",
      "PostHog",
      "Public web pages",
    ]) {
      expect(diagram, part).toContain(part);
    }
  });

  it("names the 4 source files a reviewer reads beside it", () => {
    for (const file of [
      "src/lib/agent.ts",
      "src/lib/schema.ts",
      "src/lib/tools.ts",
      "src/lib/providers.ts",
    ]) {
      expect(doc).toContain(`\`${file}\``);
    }
  });

  it("states the agents' limits as src/lib/agent.ts and the agents set them", () => {
    // Every "N steps, X dollars or T seconds" on the page is one of the three sets, and
    // the Agents table states each of them.
    const known = [DEFAULT_LIMITS, INVESTIGATION_LIMITS];
    const stated = (text: string) =>
      [
        ...text.matchAll(
          /(\d+) steps, ([\d.]+) dollars (?:and|or) (\d+) seconds/g,
        ),
      ].map(([phrase, steps, dollars, seconds]) => ({
        phrase,
        limits: known.find(
          (limit) =>
            limit.steps === Number(steps) &&
            limit.dollars === Number(dollars) &&
            limit.time === Number(seconds) * 1000,
        ),
      }));
    for (const { phrase, limits } of stated(doc))
      expect(limits, phrase).toBeDefined();
    const agents = section("## Agents");
    const inTable = stated(agents).map(({ limits }) => limits);
    for (const limits of known) expect(inTable).toContain(limits);
    expect(agents).toContain(
      `${EXPLAINER_LIMITS.maxTurns} turns, ${price(EXPLAINER_LIMITS.maxBudgetUsd)} dollars or ${EXPLAINER_LIMITS.timeMs / 60_000} minutes`,
    );
    expect(agents).toContain(`${MAX_TOOL_ROUNDS} tool rounds`);
    expect(agents).toContain(
      `${num(CHAT_MAX_OUTPUT_TOKENS)} output tokens a step`,
    );
  });

  it("names every table in src/lib/schema.ts, and counts them right", () => {
    const tables = tablesOf(SCHEMA);
    const data = section("## Data");
    expect(data).toContain(`${tables.length} tables in \`src/lib/schema.ts\``);
    for (const table of tables) expect(data, table).toContain(`\`${table}\``);
  });

  it("prices every model as src/lib/providers.ts does", () => {
    const models = section("## Models and what they cost");
    for (const model of ANTHROPIC_MODELS) {
      expect(models, model.id).toMatch(
        new RegExp(
          `\\| ${model.id}\\s*\\| ${escape(price(model.inputPrice))}\\s*\\| ${escape(price(model.outputPrice))}\\s*\\| 1/${Math.round(1 / model.cacheReadRate)} input`,
        ),
      );
    }
    expect(models).toContain(
      `a cache write costs ${CACHE_WRITE_RATE} times the input`,
    );
    // The worked bound: steps × output tokens × Haiku's output price.
    const haiku = ANTHROPIC_MODELS[0];
    const output = MAX_TOOL_ROUNDS * CHAT_MAX_OUTPUT_TOKENS;
    expect(models).toContain(
      `${num(output)} × ${price(haiku.outputPrice)} / 1,000,000 = ${((output * haiku.outputPrice) / 1_000_000).toFixed(3)} dollars`,
    );
  });

  it("lists the tools src/lib/tools.ts gives the web chat and the terminal", () => {
    const agents = section("## Agents");
    const web = row(agents, "Web chat");
    for (const role of [null, ...ROLES])
      for (const tool of toolsFor(role && { role, noteOwner: "someone" }))
        expect(mentions(web, tool.name), tool.name).toBe(true);
    const terminal = row(agents, "Terminal chat");
    for (const tool of toolsFor({ role: "admin", noteOwner: "someone" }))
      expect(mentions(terminal, tool.name), tool.name).toBe(true);
    expect(mentions(terminal, "web_search")).toBe(true);
    // The web chat never writes a ticket: no one is there to confirm it.
    expect(mentions(web, "file_ticket")).toBe(false);
    expect(mentions(web, "comment_on_ticket")).toBe(false);
  });

  it("states the chat's limits, memory and review threshold as the code sets them", () => {
    expect(doc).toContain(
      `${CHAT_BURST.limit} messages in ${CHAT_BURST.per / 60_000} minutes per browser`,
    );
    expect(doc).toContain(`${CHAT_REQUESTS_PER_HOUR} requests an hour per IP`);
    expect(doc).toContain(`${num(CONTEXT_BUDGET)} estimated tokens`);
    expect(doc).toContain(`the newest ${MAX_MEMORIES_IN_NOTE} are rendered`);
    expect(doc).toContain(`at most ${MAX_NEW_MEMORIES} new facts`);
    expect(doc).toContain(`A field under ${REVIEW_THRESHOLD}`);
    expect(doc).toContain(`${MAX_RETRIES} times (\`MAX_RETRIES\`)`);
  });

  it("keeps the document as the source: no image of the diagram in it or beside it", () => {
    expect(doc).not.toMatch(/!\[|<img\b/i);
    const images = readdirSync("docs", { recursive: true })
      .map(String)
      .filter((file) => /\.(png|jpe?g|svg|gif|webp)$/i.test(file));
    expect(images).toEqual([]);
  });

  it("marks every missing capability as missing, never as built", () => {
    const built = section("### As built");
    const missing = section("### As missing");
    const backlog = section("## Proposed backlog");
    // The fallback chain is built; a second provider behind it is not.
    expect(mentions(built, "fallback chain")).toBe(true);
    // Each capability is either built, and named only under As built, or missing, and
    // named under As missing and in the backlog, never under As built.
    const capabilities: Record<string, "built" | "missing"> = {
      "second provider": "missing",
      "circuit breaker": "missing",
      "response cache": "missing",
      "shared rate limit": "missing",
      transcripts: "missing",
      "sign-in": "built",
    };
    for (const [capability, state] of Object.entries(capabilities)) {
      const isBuilt = state === "built";
      expect(mentions(built, capability), capability).toBe(isBuilt);
      expect(mentions(missing, capability), capability).toBe(!isBuilt);
      if (!isBuilt)
        expect(mentions(backlog, capability), capability).toBe(true);
    }
  });
  it("states each call's output cap, and its cost on its task's model, as the code sets them", () => {
    const models = section("## Models and what they cost");
    // Each call's row, its cap, and the task it names, whose model prices it.
    const caps: [string, number, Task][] = [
      ["Web chat reply, each tool round", CHAT_MAX_OUTPUT_TOKENS, "chat"],
      [
        "Memory extraction after a reply",
        EXTRACTION_MAX_OUTPUT_TOKENS,
        "extract",
      ],
      [
        "Chat summary past the context budget",
        SUMMARY_MAX_OUTPUT_TOKENS,
        "summarize",
      ],
      ["Intake triage", TRIAGE_MAX_OUTPUT_TOKENS, "triage"],
      ["Voice line", LINE_MAX_OUTPUT_TOKENS, "chat"],
      ["Document classify", CLASSIFY_MAX_OUTPUT_TOKENS, "triage"],
      ["Document extract", EXTRACT_MAX_OUTPUT_TOKENS, "extract"],
      ["Generated view", GENERATE_MAX_OUTPUT_TOKENS, "generate"],
      ["Browser agent step", BROWSE_MAX_OUTPUT_TOKENS, "read"],
      [
        `Recording notes, ${DESCRIBE_BATCH} frames a call`,
        DESCRIBE_MAX_OUTPUT_TOKENS,
        "read",
      ],
    ];
    for (const [call, cap, task] of caps) {
      const { outputPrice } = priceOf(modelIdFor(task))!;
      const cells = row(models, call)
        .split("|")
        .map((cell) => cell.trim());
      expect(cells[3], call).toMatch(new RegExp(`^${escape(num(cap))} tokens`));
      expect(Number(/^[\d.]+/.exec(cells[4] ?? "")?.[0]), call).toBeCloseTo(
        (cap * outputPrice) / 1_000_000,
        10,
      );
    }
  });

  it("states the other limits as the code sets them", () => {
    const agents = section("## Agents");
    expect(row(agents, "Browser agent")).toContain(
      `${BROWSE_MAX_STEPS} steps (${BROWSE_SITE_STEPS} inside browse_site)`,
    );
    expect(row(agents, "Explainer")).toContain(
      `after ${MAX_REVISIONS} revisions`,
    );
    const days = parseInt(REVIEW_TIMEOUT);
    expect(row(agents, "Document approval")).toContain(
      `expired after ${days} days, or failed after ${STEP_RETRIES} retries a step`,
    );
    expect(doc).toContain(`waits up to ${days} days`);
    expect(doc).toContain(`up to ${MAX_UPLOAD_FILES} PDFs or images`);
    const bodyLimit = nextConfig.experimental?.serverActions?.bodySizeLimit;
    expect(bodyLimit).toMatch(/^\d+mb$/);
    expect(doc).toContain(
      `an upload at most ${String(bodyLimit).replace("mb", " MB")}`,
    );
    expect(doc).toContain(
      `\`ALERT_DAILY_DOLLARS\`, ${DEFAULT_ALERT_DAILY_DOLLARS} dollars by default`,
    );
  });
});
