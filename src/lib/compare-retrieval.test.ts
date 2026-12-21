import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import {
  AGENT_DOLLAR_LIMIT,
  answerFromTopFive,
  answerWithAgent,
  citedPaths,
  compareRetrieval,
  COMPARISON_MODEL,
  formatPair,
  formatReport,
  formatSummary,
  grade,
  RETRIEVAL_QUESTIONS,
  summarize,
  TOP_FIVE_PROMPT,
  type Answerers,
  type RetrievalQuestion,
  type Tokens,
} from "./compare-retrieval";
import { getDocument } from "./knowledge";
import { ANTHROPIC_MODELS } from "./providers";

type Part =
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: string };

const say = (text: string): Part => ({ type: "text", text });
let ids = 0;
const call = (toolName: string, input: unknown): Part => ({
  type: "tool-call",
  toolCallId: `call-${ids++}`,
  toolName,
  input: JSON.stringify(input),
});

/** A scripted model: each call answers with the next turn, the last one repeating. */
function scripted(turns: Part[][]) {
  let next = 0;
  return new MockLanguageModelV4({
    modelId: COMPARISON_MODEL,
    doGenerate: async () => {
      const parts = turns[Math.min(next++, turns.length - 1)]!;
      const calls = parts.some((part) => part.type === "tool-call");
      return {
        content: parts,
        finishReason: {
          unified: calls ? "tool-calls" : "stop",
          raw: undefined,
        },
        usage: {
          inputTokens: {
            total: 100,
            noCache: 100,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 20, text: 20, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}

const REFUND: RetrievalQuestion = RETRIEVAL_QUESTIONS[0]!;
const SOFTWARE: RetrievalQuestion = RETRIEVAL_QUESTIONS[5]!;

describe("the 10 questions", () => {
  it("are 5 that sit in one section and 5 that span documents or parts of one", () => {
    expect(RETRIEVAL_QUESTIONS).toHaveLength(10);
    const kinds = RETRIEVAL_QUESTIONS.map((question) => question.kind);
    expect(kinds.filter((kind) => kind === "one section")).toHaveLength(5);
    expect(kinds.filter((kind) => kind === "spans")).toHaveLength(5);
    for (const question of RETRIEVAL_QUESTIONS.filter(
      (question) => question.kind === "spans",
    ))
      expect(question.facts.length).toBeGreaterThan(1);
  });

  it("expect only facts the documents they cite really state", () => {
    for (const question of RETRIEVAL_QUESTIONS) {
      for (const fact of question.facts) {
        expect(fact.in.length).toBeGreaterThan(0);
        for (const path of fact.in) {
          const document = getDocument(path);
          expect(document, path).not.toBeNull();
          expect(
            fact.pattern.test(document!.body),
            `${path} states ${fact.says}`,
          ).toBe(true);
        }
      }
    }
  });

  it("run on claude-haiku-5-5, a model with known prices", () => {
    expect(COMPARISON_MODEL).toBe("claude-haiku-5-5");
    expect(ANTHROPIC_MODELS.map((model) => model.id)).toContain(
      COMPARISON_MODEL,
    );
  });
});

describe("grade", () => {
  it("is correct when the answer states the figure and cites a document that holds it", () => {
    expect(
      grade(
        "You can refund up to $200 alone [policies/refunds#Refunds a support agent can approve alone].",
        REFUND,
      ),
    ).toEqual({ correct: true, missing: [], uncited: [] });
  });

  it("is wrong without the figure, or without citing where it comes from", () => {
    expect(grade("Ask Finance [policies/refunds].", REFUND)).toMatchObject({
      correct: false,
      missing: ["$200"],
    });
    expect(grade("You can refund up to $200.", REFUND)).toMatchObject({
      correct: false,
      uncited: ["$200"],
    });
    expect(grade("Up to $200 [policies/travel].", REFUND)).toMatchObject({
      correct: false,
      uncited: ["$200"],
    });
  });

  it("needs every fact of a question that spans documents", () => {
    const partial = grade(
      "Anything over $30 a month needs written approval [policies/expenses].",
      SOFTWARE,
    );
    expect(partial).toMatchObject({
      correct: false,
      missing: ["IT approval for new software"],
    });
    expect(
      grade(
        "IT approves every tool first [it/requesting-software]; over $30 a month needs your manager's written approval [policies/expenses].",
        SOFTWARE,
      ).correct,
    ).toBe(true);
  });

  it("needs the rule itself, not a mention of it, as in the live run's split-refund answers", () => {
    const split = RETRIEVAL_QUESTIONS[6]!;
    // Top-5's answer on the live run: the figure and Finance, but not the rule.
    expect(
      grade(
        "I can't confirm that. The excerpts don't say whether splitting a refund is allowed. They do say a refund above $200 needs Finance approval before you issue it [faq/how-much-can-support-refund#Refunds above $200].",
        split,
      ),
    ).toMatchObject({
      correct: false,
      missing: ["the rule against splitting a refund"],
    });
    for (const rule of [
      "Splitting a larger refund into smaller ones to stay under the $200 limit is prohibited (faq/how-much-can-support-refund). Finance approves first.",
      "No: do not split it. Above $200, Finance approves first [policies/refunds].",
      "You can never split a refund; above $200 Finance approves it [manuals/processing-a-customer-refund].",
    ])
      expect(grade(rule, split).correct, rule).toBe(true);
  });

  it("finds document paths in brackets, findings and plain text", () => {
    expect(
      citedPaths(
        "[faq/when-is-payday#Payday] (source: people/salary-and-payroll) and policies/refunds.",
      ),
    ).toEqual([
      "faq/when-is-payday",
      "people/salary-and-payroll",
      "policies/refunds",
    ]);
    expect(citedPaths("See https://example.com/a-b and nothing else.")).toEqual(
      [],
    );
  });
});

describe("answerFromTopFive", () => {
  it("pastes the 5 best chunks, each under its path#heading, into one call and counts its tokens", async () => {
    const model = scripted([
      [say("Up to $200 [policies/refunds#Refunds above the $200 limit].")],
    ]);
    const answer = await answerFromTopFive(REFUND.question, model, null);

    expect(model.doGenerateCalls).toHaveLength(1);
    const prompt = model.doGenerateCalls[0]!.prompt;
    expect(prompt[0]).toMatchObject({
      role: "system",
      content: TOP_FIVE_PROMPT,
    });
    const text = JSON.stringify(prompt.at(-1));
    expect(text.match(/\[[a-z]+\/[a-z0-9-]+#[^\]]+\]\\n/g)).toHaveLength(5);
    expect(text).toContain("policies/refunds#");
    expect(text).toContain(REFUND.question);
    expect(model.doGenerateCalls[0]!.tools ?? []).toEqual([]);
    expect(answer).toEqual({
      text: "Up to $200 [policies/refunds#Refunds above the $200 limit].",
      tokens: { input: 100, output: 20, total: 120 },
      // 100 in and 20 out at Haiku's price.
      dollars: (100 * 0.1 + 20 * 0.5) / 1_000_000,
    });
  });
});

describe("answerWithAgent", () => {
  it("has the analyst ask the knowledge base specialist, no web, and counts the tokens of every agent's step", async () => {
    // One model for both agents: the analyst asks, the specialist explores and answers,
    // then the analyst writes the report.
    const model = scripted([
      [call("ask_knowledge_base", { question: REFUND.question })],
      [say("I'll search."), call("find", { query: "refund approval" })],
      [say("I'll read refunds."), call("cat", { path: "policies/refunds" })],
      [
        say("I'll save it."),
        call("save_finding", {
          text: "Agents refund up to $200 alone.",
          source: "policies/refunds",
        }),
      ],
      [say("Agents refund up to $200 alone (policies/refunds).")],
      [call("write_report", { report: "Up to $200 without approval." })],
    ]);
    const answer = await answerWithAgent(REFUND.question, model);

    expect(model.doGenerateCalls).toHaveLength(6);
    const toolsOn = (n: number) =>
      (model.doGenerateCalls[n]!.tools ?? []).map((tool) => tool.name).sort();
    expect(toolsOn(0)).toEqual(["ask_knowledge_base", "write_report"]);
    expect(toolsOn(1)).toEqual([
      "answer",
      "cat",
      "find",
      "grep",
      "ls",
      "save_finding",
    ]);
    expect(answer.tokens).toEqual({ input: 600, output: 120, total: 720 });
    // 6 Haiku calls of 100 in and 20 out: the analyst's and the specialist's.
    expect(answer.dollars).toBeCloseTo((6 * (100 * 0.1 + 20 * 0.5)) / 1e6, 12);
    expect(answer.text).toContain("Up to $200 without approval.");
    expect(answer.text).toContain("(source: policies/refunds)");
    expect(grade(answer.text, REFUND).correct).toBe(true);
    expect(AGENT_DOLLAR_LIMIT).toBe(0.1);
  });

  it("caps each specialist call at the same $0.10 as the analyst", async () => {
    // Each call costs $0.12 at Opus prices (6,000 output tokens): over $0.10, so the
    // specialist stops after 1 call ($0.20 would allow 2), and so does the analyst.
    const turns = [
      [call("ask_knowledge_base", { question: REFUND.question })],
      [call("find", { query: "refund" })],
    ];
    let next = 0;
    const model = new MockLanguageModelV4({
      modelId: "claude-opus-5-5",
      doGenerate: async () => ({
        content: turns[Math.min(next++, turns.length - 1)]!,
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: {
          inputTokens: {
            total: 0,
            noCache: 0,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 6_000, text: 6_000, reasoning: undefined },
        },
        warnings: [],
      }),
    });
    const answer = await answerWithAgent(REFUND.question, model);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(answer.failure).toBe("stopped at its dollars limit");
  });
});

const tokens = (total: number): Tokens => ({
  input: total - 10,
  output: 10,
  total,
});

/** Fake answerers: right or wrong per question, with fixed token counts. */
function answerers(
  topFive: Record<string, string>,
  agent: Record<string, string>,
): Answerers & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    topFive: async (question) => {
      asked.push(`top-5: ${question}`);
      return {
        text: topFive[question] ?? "I don't know.",
        tokens: tokens(1_000),
        dollars: 0.0001,
      };
    },
    agent: async (question) => {
      asked.push(`agent: ${question}`);
      return {
        text: agent[question] ?? "I don't know.",
        tokens: tokens(15_000),
        dollars: 0.0045,
      };
    },
  };
}

const RIGHT_REFUND = "Up to $200 [policies/refunds].";
const RIGHT_SOFTWARE =
  "IT approves it first [it/requesting-software]; over $30 a month needs written approval [policies/expenses].";

describe("compareRetrieval", () => {
  it("asks each question both ways, grades all the answers and reports each pair as it goes", async () => {
    const questions = [REFUND, SOFTWARE];
    const fake = answerers(
      { [REFUND.question]: RIGHT_REFUND },
      {
        [REFUND.question]: RIGHT_REFUND,
        [SOFTWARE.question]: RIGHT_SOFTWARE,
      },
    );
    const seen: number[] = [];
    const pairs = await compareRetrieval(questions, fake, (_, index) =>
      seen.push(index),
    );

    expect(seen).toEqual([0, 1]);
    expect(fake.asked).toEqual([
      `top-5: ${REFUND.question}`,
      `agent: ${REFUND.question}`,
      `top-5: ${SOFTWARE.question}`,
      `agent: ${SOFTWARE.question}`,
    ]);
    expect(pairs.map((pair) => pair.topFive.grade.correct)).toEqual([
      true,
      false,
    ]);
    expect(pairs.map((pair) => pair.agent.grade.correct)).toEqual([true, true]);

    const printed = formatPair(pairs[1]!, 1);
    // The row ends with both answers' dollars.
    expect(printed.split("\n")[0]).toBe(
      `2. ${SOFTWARE.question} (spans) · top-5 $0.000100 · agent $0.004500`,
    );
    expect(printed).toContain(
      "Top-5 (1,000 tokens: 990 in, 10 out): WRONG (doesn't state the $30 a month limit;",
    );
    expect(printed).toContain(
      "Agent (15,000 tokens: 14,990 in, 10 out): CORRECT",
    );
    expect(printed).toContain(RIGHT_SOFTWARE);
  });
});

describe("the list", () => {
  async function run() {
    // Top-5 right on the one-section questions, wrong (and uncited) on the rest; the
    // agent right everywhere but the courier question.
    const right: Record<string, string> = {};
    for (const question of RETRIEVAL_QUESTIONS)
      right[question.question] = question.facts
        .map(
          // The words that state the fact in its first document, then that document.
          (fact) =>
            `${fact.pattern.exec(getDocument(fact.in[0]!)!.body)![0]} [${fact.in[0]}]`,
        )
        .join("; ");
    const topFive = Object.fromEntries(
      RETRIEVAL_QUESTIONS.filter((q) => q.kind === "one section").map((q) => [
        q.question,
        right[q.question]!,
      ]),
    );
    const agent = { ...right };
    delete agent[RETRIEVAL_QUESTIONS[4]!.question];
    return compareRetrieval(RETRIEVAL_QUESTIONS, answerers(topFive, agent));
  }

  it("names each question one approach got wrong, with the token ratio and the hybrid", async () => {
    const pairs = await run();
    const summary = summarize(pairs);

    expect(summary.ratio).toBe(15);
    expect(summary.onlyTopFive.map((pair) => pair.question)).toEqual([
      RETRIEVAL_QUESTIONS[4],
    ]);
    expect(summary.onlyAgent).toHaveLength(5);
    // The 5 uncited top-5 answers escalate; the cited ones stay with top-5.
    expect(summary.hybrid).toEqual({
      correct: 10,
      tokens: 10 * 1_000 + 5 * 15_000,
      escalated: 5,
    });

    const list = formatSummary(pairs);
    expect(list).toContain("The agent spent 15.0 times the tokens of top-5.");
    expect(list).toContain(
      `Only top-5 got these right; the agent:\n\n- ${RETRIEVAL_QUESTIONS[4]!.question} (one section): WRONG (doesn't state 16:00)`,
    );
    for (const question of RETRIEVAL_QUESTIONS.slice(5))
      expect(list).toContain(`- ${question.question} (spans): WRONG`);
    expect(list).toContain(
      "- Confirmed: the agent spends 10 to 20 times the tokens (it spent 15.0 times).",
    );
    expect(list).toContain(
      "- Confirmed: the agent gets right more of the questions that span documents",
    );
    expect(list).toContain(
      "- Confirmed: top-5 is enough when the answer sits in one section the question names (top-5 5/5).",
    );
    expect(list).toContain("- Confirmed: a hybrid");
  });

  it("goes into the kept report with one row per question", async () => {
    const report = formatReport(await run(), "2026-12-14");
    expect(report).toMatch(/^# Retrieval comparison\n/);
    expect(report).toContain("run on 2026-12-14");
    expect(report).toContain("`claude-haiku-5-5`");
    expect(report.match(/^\| \d+ \|/gm)).toHaveLength(10);
    expect(report).toContain(
      "| one section | correct, 1,000 | wrong, 15,000 |",
    );
    expect(report).toContain("## Questions one approach got wrong");
  });

  it("says when the run does not confirm the trade", async () => {
    const fake = answerers({}, {});
    const list = formatSummary(
      await compareRetrieval([REFUND, SOFTWARE], fake),
    );
    expect(list).toContain("- Not confirmed: top-5 is enough");
    expect(list).toContain("- Not confirmed: the agent gets right more");
    expect(list).toContain("Only the agent got these right; top-5:\n\n- none");
  });
});

describe("a run that goes wrong", () => {
  it("counts a failed call as a failed answer and goes on with the next question", async () => {
    const fake = answerers({ [REFUND.question]: RIGHT_REFUND }, {});
    const pairs = await compareRetrieval([SOFTWARE, REFUND], {
      ...fake,
      topFive: async (question) => {
        if (question === SOFTWARE.question) throw new Error("529 overloaded");
        return fake.topFive(question);
      },
    });

    expect(pairs).toHaveLength(2);
    expect(pairs[0]!.topFive).toEqual({
      text: "",
      tokens: { input: 0, output: 0, total: 0 },
      // What the failed call spent is unknown, not $0.
      dollars: null,
      grade: {
        correct: false,
        missing: [],
        uncited: [],
        failure: "the call failed: 529 overloaded",
      },
    });
    expect(formatPair(pairs[0]!, 0)).toContain(
      "Top-5 (0 tokens: 0 in, 0 out): FAILED (the call failed: 529 overloaded)",
    );
    expect(formatPair(pairs[0]!, 0).split("\n")[0]).toMatch(
      / · top-5 n\/a · agent \$0\.004500$/,
    );
    expect(pairs[1]!.topFive.grade.correct).toBe(true);
    expect(formatReport(pairs, "2026-12-14")).toContain("| failed, 0 |");
  });

  it("doesn't invent a ratio when top-5 spent no tokens", async () => {
    const fake = answerers({}, { [REFUND.question]: RIGHT_REFUND });
    const pairs = await compareRetrieval([REFUND, SOFTWARE], {
      ...fake,
      topFive: async () => {
        throw new Error("529 overloaded");
      },
    });

    expect(summarize(pairs).ratio).toBeNull();
    const list = formatSummary(pairs);
    expect(list).not.toContain("0.0 times");
    expect(list).toContain("unknown");
    expect(list).toContain(
      "- Not confirmed: the agent spends 10 to 20 times the tokens (the ratio is unknown: top-5 spent no tokens).",
    );
  });

  it("escapes a pipe in a question, so every row keeps its cells", async () => {
    const piped = { ...REFUND, question: "Refunds | credits: what's the cap?" };
    const report = formatReport(
      await compareRetrieval([piped, SOFTWARE], answerers({}, {})),
      "2026-12-14",
    );

    expect(report).toContain("Refunds \\| credits: what's the cap?");
    // Cells split on pipes that aren't escaped; every row of the table has the same count.
    const rows = report
      .split("\n")
      .filter((line) => /^\| (\d+|#|-) \|/.test(line));
    expect(rows).toHaveLength(4);
    const cells = rows.map((row) => row.split(/(?<!\\)\|/).length);
    expect(new Set(cells).size).toBe(1);
  });

  it("grades an investigation a limit stopped as failed, even when its findings would pass", async () => {
    // The specialist saves the right finding, then the analyst never writes the
    // report: its step limit stops it.
    const model = scripted([
      [call("ask_knowledge_base", { question: REFUND.question })],
      [
        call("save_finding", {
          text: "Agents refund up to $200 alone.",
          source: "policies/refunds",
        }),
      ],
      [say("Saved.")],
      // The analyst then calls a tool it doesn't have, until its 15 steps run out.
      [call("find", { query: "refund" })],
    ]);
    const answer = await answerWithAgent(REFUND.question, model);
    expect(answer.failure).toBe("stopped at its steps limit");
    expect(answer.text).toContain("(source: policies/refunds)");

    const [pair] = await compareRetrieval([REFUND], {
      topFive: async () => ({ text: RIGHT_REFUND, tokens: tokens(1_000) }),
      agent: async () => answer,
    });
    expect(pair!.agent.grade).toMatchObject({
      correct: false,
      failure: "stopped at its steps limit",
    });
    expect(formatPair(pair!, 0)).toContain(
      "FAILED (stopped at its steps limit)",
    );
  });
});
