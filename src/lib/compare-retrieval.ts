import "server-only";

import { generateText, type LanguageModel, type LanguageModelUsage } from "ai";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for
// `pnpm compare:retrieval`.
import { customer } from "./customer.ts";
import type { Embedder } from "./embeddings.ts";
import { investigate } from "./investigate.ts";
import { find, SECTIONS, type Found } from "./knowledge.ts";
import { costOf } from "./providers.ts";
import { modelIdOf, type Route } from "./routing.ts";
import type { Tool } from "./tools.ts";

/**
 * Two ways to answer a question from the knowledge base, side by side:
 *
 * - **top-5**: the 5 chunks `find` ranks best, pasted into a single model call;
 * - **agent**: the investigation (`investigate`): its analyst asks the knowledge base
 *   specialist, which explores with find, ls, cat and grep, then writes its report.
 *
 * Both run on the same model, so the comparison measures retrieval, not model size. An
 * answer is correct when it states the figure or rule the document gives and cites the
 * document that holds it; the tokens it spends are its price.
 */

/** The route both approaches run on: one model on purpose, so a task's route can't move it. */
export const COMPARISON_ROUTE = "anthropic/small" satisfies Route;

/** The model both approaches run on. */
export const COMPARISON_MODEL = modelIdOf(COMPARISON_ROUTE);

/** Chunks the top-5 approach pastes into its one call. */
export const TOP_K = 5;

/** The analyst's spending cap per question, and each specialist call's, below their usual $0.50 and $0.20. */
export const AGENT_DOLLAR_LIMIT = 0.1;

/** A top-5 answer's output cap: one short answer. */
export const TOP_FIVE_MAX_TOKENS = 1_000;

/** One fact a correct answer must state, and the documents that hold it. */
export type ExpectedFact = {
  /** The figure or rule in plain words, for the report. */
  says: string;
  /** Matches the fact in an answer. */
  pattern: RegExp;
  /** Document paths that state it; citing any one of them counts. */
  in: string[];
};

/** Where a question's answer sits. */
export type QuestionKind =
  /** One section, which the question's words name. */
  | "one section"
  /** Several facts, from different documents or different parts of one. */
  | "spans";

export type RetrievalQuestion = {
  question: string;
  kind: QuestionKind;
  facts: ExpectedFact[];
};

/**
 * The 10 questions, each with the facts a correct answer states. The first 5 sit in one
 * section the question names; the last 5 need several facts, often from different
 * documents. Every fact's pattern is tested against every document it lists.
 */
export const RETRIEVAL_QUESTIONS: RetrievalQuestion[] = [
  {
    question:
      "How much can a support agent refund a customer without anyone's approval?",
    kind: "one section",
    facts: [
      {
        says: "$200",
        pattern: /\$\s?200\b/,
        in: [
          "policies/refunds",
          "manuals/processing-a-customer-refund",
          "faq/how-much-can-support-refund",
        ],
      },
    ],
  },
  {
    question: "How many days of paid vacation do I get a year?",
    kind: "one section",
    facts: [
      {
        says: "25 days",
        pattern: /\b25\b/,
        in: ["policies/time-off", "faq/how-many-vacation-days-do-i-get"],
      },
    ],
  },
  {
    question: "What is the hotel limit per night in a high-cost city?",
    kind: "one section",
    facts: [
      {
        says: "$300 a night",
        pattern: /\$\s?300\b/,
        in: [
          "policies/travel",
          "faq/how-much-can-i-spend-on-a-hotel",
          "manuals/booking-work-travel",
        ],
      },
    ],
  },
  {
    question: "How big is the referral bonus for referring a candidate?",
    kind: "one section",
    facts: [
      {
        says: "$2,000",
        pattern: /\$\s?2,?000\b/,
        in: ["people/referring-a-candidate"],
      },
    ],
  },
  {
    question: "At what time does the courier pick up parcels from the office?",
    kind: "one section",
    facts: [
      {
        says: "16:00",
        pattern: /\b16[:.]00\b|\b4(?::00)?\s?pm\b/i,
        in: ["manuals/shipping-parcels"],
      },
    ],
  },
  {
    question:
      "My team wants a $40 a month tool. Can I just buy it and claim it back?",
    kind: "spans",
    facts: [
      {
        says: "the $30 a month limit",
        pattern: /\$\s?30\b/,
        in: [
          "it/requesting-software",
          "policies/expenses",
          "manuals/submitting-an-expense-claim",
        ],
      },
      {
        says: "IT approval for new software",
        pattern: /\bIT\b[^.\n]*approv|approv[^.\n]*\bIT\b/,
        in: ["it/requesting-software"],
      },
      {
        says: "the manager's written approval first",
        pattern: /written approval/i,
        in: [
          "it/requesting-software",
          "policies/expenses",
          "manuals/submitting-an-expense-claim",
        ],
      },
    ],
  },
  {
    question:
      "A customer is owed $350. Can I issue two refunds of $175 so I don't need anyone's approval?",
    kind: "spans",
    facts: [
      {
        says: "the $200 limit",
        pattern: /\$\s?200\b/,
        in: [
          "policies/refunds",
          "manuals/processing-a-customer-refund",
          "faq/how-much-can-support-refund",
        ],
      },
      {
        says: "the rule against splitting a refund",
        // "Do not split", "never split", "splitting ... is prohibited": the rule itself,
        // not a mention of splitting.
        pattern:
          /\b(?:not|never|can't|cannot|mustn't|shouldn't)\s+(?:\w+\s+)?split|\bsplit\w*\b[^.\n]*\b(?:not allowed|prohibited|forbidden)/i,
        in: [
          "policies/refunds",
          "manuals/processing-a-customer-refund",
          "faq/how-much-can-support-refund",
        ],
      },
    ],
  },
  {
    question:
      "I want to go to a conference: what does my learning budget give me a year, and how much can the hotel cost per night in a normal city?",
    kind: "spans",
    facts: [
      {
        says: "$1,000 a year",
        pattern: /\$\s?1,?000\b/,
        in: ["people/learning-budget"],
      },
      {
        says: "$200 a night",
        pattern: /\$\s?200\b/,
        in: [
          "policies/travel",
          "faq/how-much-can-i-spend-on-a-hotel",
          "manuals/booking-work-travel",
        ],
      },
    ],
  },
  {
    question:
      "If I put 8% of my salary into my pension, how much does my employer add, and when does a change to my contribution start?",
    kind: "spans",
    facts: [
      {
        says: "a 5% match",
        pattern: /\b5\s?%/,
        in: ["people/pension"],
      },
      {
        says: "from the next payroll",
        pattern: /next (payroll|payday|pay\b)/i,
        in: ["people/pension"],
      },
    ],
  },
  {
    question:
      "My work laptop was stolen. How fast do I have to report it, and which passwords do I change?",
    kind: "spans",
    facts: [
      {
        says: "within 1 hour",
        pattern: /\b(1|one) hour\b/i,
        in: [
          "it/lost-or-stolen-devices",
          "policies/information-security",
          "manuals/shipping-parcels",
        ],
      },
      {
        says: "the password manager's master password",
        pattern: /master password/i,
        in: ["it/lost-or-stolen-devices"],
      },
    ],
  },
];

/** What an answer cost: the tokens of every model call it made. */
export type Tokens = { input: number; output: number; total: number };

const NO_TOKENS: Tokens = { input: 0, output: 0, total: 0 };

/** Adds one model call's usage to a running count. */
function addUsage(tokens: Tokens, usage: LanguageModelUsage): Tokens {
  const input = tokens.input + (usage.inputTokens ?? 0);
  const output = tokens.output + (usage.outputTokens ?? 0);
  return { input, output, total: input + output };
}

/** One answer, what it cost and how it was graded. */
export type Answer = {
  text: string;
  tokens: Tokens;
  /**
   * Dollars, from the price table in `providers.ts` (0 for a model with no price); null
   * when the call threw, since what it spent before failing is unknown.
   */
  dollars: number | null;
  grade: Grade;
};

/** Whether an answer is correct, and what it missed when it isn't. */
export type Grade = {
  correct: boolean;
  /** Facts the answer doesn't state. */
  missing: string[];
  /** Facts it states without citing a document that holds them. */
  uncited: string[];
  /** Why there is no full answer to grade: the call failed, or the agent stopped at a limit. */
  failure?: string;
};

/**
 * What an answerer hands back: the answer, its tokens and dollars (0 when left out), and
 * why it is incomplete, if it is.
 */
export type Answered = {
  text: string;
  tokens: Tokens;
  dollars?: number | null;
  failure?: string;
};

/** A document path such as `policies/refunds`, in any citation form. */
const CITATION = new RegExp(
  `\\b(?:${SECTIONS.join("|")})/[a-z0-9]+(?:-[a-z0-9]+)*`,
  "g",
);

/** The document paths an answer cites. */
export function citedPaths(answer: string): string[] {
  return [...new Set(answer.match(CITATION) ?? [])];
}

/**
 * Grades an answer: correct when it states every expected fact and cites, for each, one
 * of the documents that holds it.
 */
export function grade(answer: string, question: RetrievalQuestion): Grade {
  const cited = new Set(citedPaths(answer));
  const missing: string[] = [];
  const uncited: string[] = [];
  for (const fact of question.facts) {
    if (!fact.pattern.test(answer)) missing.push(fact.says);
    else if (!fact.in.some((path) => cited.has(path))) uncited.push(fact.says);
  }
  return {
    correct: missing.length === 0 && uncited.length === 0,
    missing,
    uncited,
  };
}

export const TOP_FIVE_PROMPT = `You answer an employee's question from excerpts of ${customer.name}'s knowledge base, and only from them.

Each excerpt starts with its source in brackets, as [path#heading]. After each fact you use, cite its excerpt's source in brackets the same way, such as [policies/refunds#Refunds above the $200 limit].

If the excerpts don't hold the answer, or only part of it, say what is missing instead of guessing. Keep the answer short.`;

/** The excerpts for the top-5 call: each chunk under its `[path#heading]`. */
export function excerpts(found: Found[]): string {
  return found
    .map((chunk) => `[${chunk.path}#${chunk.heading}]\n${chunk.content}`)
    .join("\n\n");
}

/** Answers from the TOP_K best chunks, pasted into a single call. */
export async function answerFromTopFive(
  question: string,
  model: LanguageModel,
  embedder: Embedder | null,
): Promise<Answered> {
  const { results } = await find(question, embedder, SECTIONS, TOP_K);
  const response = await generateText({
    model,
    system: TOP_FIVE_PROMPT,
    prompt: `Excerpts:\n\n${excerpts(results)}\n\nQuestion: ${question}`,
    maxOutputTokens: TOP_FIVE_MAX_TOKENS,
  });
  return {
    text: response.text.trim(),
    tokens: addUsage(NO_TOKENS, response.usage),
    dollars: costOf(
      typeof model === "string" ? model : model.modelId,
      response.usage,
    ),
  };
}

/**
 * Answers with the investigation: the analyst and its knowledge base specialist, both on
 * `model`, with no web. Its report and findings, each finding with its source path. The
 * analyst and each specialist call stay within AGENT_DOLLAR_LIMIT, and the tokens of
 * every agent's every step count.
 */
export async function answerWithAgent(
  question: string,
  model: LanguageModel,
  knowledge?: Tool[],
): Promise<Answered> {
  let tokens = NO_TOKENS;
  const result = await investigate(
    question,
    { analyst: model, specialist: model },
    {
      web: false,
      knowledge,
      limits: {
        analyst: { dollars: AGENT_DOLLAR_LIMIT },
        specialist: { dollars: AGENT_DOLLAR_LIMIT },
      },
      on: { usage: (_agent, usage) => (tokens = addUsage(tokens, usage)) },
    },
  );
  return {
    text: result.report.trim(),
    tokens,
    // Every agent's model calls: the analyst's and each specialist run's.
    dollars: result.total,
    // A run a limit stopped wrote no report: its findings so far aren't an answer.
    ...(result.stopped === "answered"
      ? {}
      : { failure: `stopped at its ${result.stopped} limit` }),
  };
}

/** One question with its two answers. */
export type Pair = {
  question: RetrievalQuestion;
  topFive: Answer;
  agent: Answer;
};

export type Answerers = {
  topFive: (question: string) => Promise<Answered>;
  agent: (question: string) => Promise<Answered>;
};

/**
 * Asks each question both ways, one question at a time, and grades every answer.
 * `on` gets each pair as soon as it is graded, so a long run prints as it goes.
 */
export async function compareRetrieval(
  questions: RetrievalQuestion[],
  answerers: Answerers,
  on?: (pair: Pair, index: number) => void,
): Promise<Pair[]> {
  const pairs: Pair[] = [];
  for (const [index, question] of questions.entries()) {
    // A failed call costs this answer, not the run: the pairs already paid for still
    // print and count.
    const answer = async (
      answerer: (question: string) => Promise<Answered>,
    ): Promise<Answer> => {
      let answered: Answered;
      try {
        answered = await answerer(question.question);
      } catch (error) {
        answered = {
          text: "",
          tokens: NO_TOKENS,
          dollars: null,
          failure: `the call failed: ${(error as Error).message}`,
        };
      }
      const { failure, dollars = 0, ...rest } = answered;
      return {
        ...rest,
        dollars,
        grade: failure
          ? { correct: false, missing: [], uncited: [], failure }
          : grade(answered.text, question),
      };
    };
    const pair: Pair = {
      question,
      topFive: await answer(answerers.topFive),
      agent: await answer(answerers.agent),
    };
    pairs.push(pair);
    on?.(pair, index);
  }
  return pairs;
}

const count = (n: number) => n.toLocaleString("en-US");

function describeGrade(grade: Grade): string {
  if (grade.correct) return "CORRECT";
  if (grade.failure) return `FAILED (${grade.failure})`;
  const why = [
    ...grade.missing.map((fact) => `doesn't state ${fact}`),
    ...grade.uncited.map((fact) => `doesn't cite where ${fact} comes from`),
  ];
  return `WRONG (${why.join("; ")})`;
}

/** Dollars to the millionth, as /cost and /investigate show them; n/a when unknown. */
const formatDollars = (value: number | null) =>
  value === null ? "n/a" : `$${value.toFixed(6)}`;

function describeTokens(tokens: Tokens): string {
  return `${count(tokens.total)} tokens: ${count(tokens.input)} in, ${count(tokens.output)} out`;
}

const indent = (text: string) =>
  text
    .split("\n")
    .map((line) => `     ${line}`)
    .join("\n");

/** One pair for the terminal: the question, then each answer with its tokens and grade. */
export function formatPair(pair: Pair, index: number): string {
  return [
    // Each row ends with what both answers cost.
    `${index + 1}. ${pair.question.question} (${pair.question.kind}) · top-5 ${formatDollars(pair.topFive.dollars)} · agent ${formatDollars(pair.agent.dollars)}`,
    `   Top-5 (${describeTokens(pair.topFive.tokens)}): ${describeGrade(pair.topFive.grade)}`,
    indent(pair.topFive.text),
    `   Agent (${describeTokens(pair.agent.tokens)}): ${describeGrade(pair.agent.grade)}`,
    indent(pair.agent.text),
  ].join("\n");
}

/** What the run adds up to, and what a hybrid would have scored. */
export type Summary = {
  topFive: { correct: number; tokens: number };
  agent: { correct: number; tokens: number };
  /** Agent tokens per top-5 token, over the whole run; null when top-5 spent none. */
  ratio: number | null;
  /** Questions only the agent got right. */
  onlyAgent: Pair[];
  /** Questions only top-5 got right. */
  onlyTopFive: Pair[];
  /** Questions both got wrong. */
  neither: Pair[];
  /**
   * Top-5 first, the agent only when the top-5 answer cites no document: judged from
   * the two runs, not run on its own.
   */
  hybrid: { correct: number; tokens: number; escalated: number };
};

export function summarize(pairs: Pair[]): Summary {
  const total = (pick: (pair: Pair) => Answer) => ({
    correct: pairs.filter((pair) => pick(pair).grade.correct).length,
    tokens: pairs.reduce((sum, pair) => sum + pick(pair).tokens.total, 0),
  });
  const topFive = total((pair) => pair.topFive);
  const agent = total((pair) => pair.agent);
  const hybrid = { correct: 0, tokens: 0, escalated: 0 };
  for (const pair of pairs) {
    hybrid.tokens += pair.topFive.tokens.total;
    if (citedPaths(pair.topFive.text).length > 0) {
      if (pair.topFive.grade.correct) hybrid.correct++;
    } else {
      hybrid.escalated++;
      hybrid.tokens += pair.agent.tokens.total;
      if (pair.agent.grade.correct) hybrid.correct++;
    }
  }
  return {
    topFive,
    agent,
    ratio: topFive.tokens ? agent.tokens / topFive.tokens : null,
    onlyAgent: pairs.filter(
      (pair) => pair.agent.grade.correct && !pair.topFive.grade.correct,
    ),
    onlyTopFive: pairs.filter(
      (pair) => pair.topFive.grade.correct && !pair.agent.grade.correct,
    ),
    neither: pairs.filter(
      (pair) => !pair.topFive.grade.correct && !pair.agent.grade.correct,
    ),
    hybrid,
  };
}

const listQuestions = (pairs: Pair[], answer: (pair: Pair) => Answer) =>
  pairs.length
    ? pairs
        .map(
          (pair) =>
            `- ${pair.question.question} (${pair.question.kind}): ${describeGrade(answer(pair).grade)}`,
        )
        .join("\n")
    : "- none";

/** A table cell's text: one line, without pipes. */
const cell = (text: string) => text.replace(/\s+/g, " ").replace(/\|/g, "\\|");

/**
 * The kept list for docs/retrieval-comparison.md: when and on what it ran, one row per
 * question with both grades and token counts, then the summary.
 */
export function formatReport(pairs: Pair[], ranOn: string): string {
  const mark = (answer: Answer) =>
    `${answer.grade.correct ? "correct" : answer.grade.failure ? "failed" : "wrong"}, ${count(answer.tokens.total)}`;
  return [
    `# Retrieval comparison`,
    ``,
    `\`pnpm compare:retrieval\`, run on ${ranOn}: ${pairs.length} questions over the knowledge base, each answered from the ${TOP_K} best chunks in one call and by the investigation agent exploring with find, ls, cat and grep, both on \`${COMPARISON_MODEL}\`. An answer is correct when it states the figure or rule the document gives and cites the document that holds it; the tokens it spends are its price.`,
    ``,
    `| # | Question | Kind | Top-5 (tokens) | Agent (tokens) |`,
    `| - | -------- | ---- | -------------- | -------------- |`,
    ...pairs.map(
      (pair, index) =>
        `| ${index + 1} | ${cell(pair.question.question)} | ${pair.question.kind} | ${mark(pair.topFive)} | ${mark(pair.agent)} |`,
    ),
    ``,
    formatSummary(pairs),
    ``,
  ].join("\n");
}

/**
 * The list: the totals, each question one approach got wrong, what a hybrid would have
 * scored, and whether the run confirms the expected trade. Markdown, so the same text
 * prints in the terminal and goes into docs/retrieval-comparison.md.
 */
export function formatSummary(pairs: Pair[]): string {
  const summary = summarize(pairs);
  const n = pairs.length;
  const { ratio } = summary;
  const spent =
    ratio === null
      ? "the ratio is unknown: top-5 spent no tokens"
      : `it spent ${ratio.toFixed(1)} times`;
  const spans = pairs.filter((pair) => pair.question.kind === "spans");
  const oneSection = pairs.filter(
    (pair) => pair.question.kind === "one section",
  );
  const correctOn = (group: Pair[], answer: (pair: Pair) => Answer) =>
    group.filter((pair) => answer(pair).grade.correct).length;
  const check = (holds: boolean, text: string) =>
    `- ${holds ? "Confirmed" : "Not confirmed"}: ${text}`;

  return [
    `## Totals`,
    ``,
    `| Approach | Correct | Tokens |`,
    `| -------- | ------- | ------ |`,
    `| Top-5 chunks, one call | ${summary.topFive.correct}/${n} | ${count(summary.topFive.tokens)} |`,
    `| Investigation agent | ${summary.agent.correct}/${n} | ${count(summary.agent.tokens)} |`,
    `| Hybrid (judged, not run) | ${summary.hybrid.correct}/${n} | ${count(summary.hybrid.tokens)} |`,
    ``,
    ratio === null
      ? `The token ratio is unknown: top-5 spent no tokens.`
      : `The agent spent ${ratio.toFixed(1)} times the tokens of top-5.`,
    ``,
    `## Questions one approach got wrong`,
    ``,
    `Only the agent got these right; top-5:`,
    ``,
    listQuestions(summary.onlyAgent, (pair) => pair.topFive),
    ``,
    `Only top-5 got these right; the agent:`,
    ``,
    listQuestions(summary.onlyTopFive, (pair) => pair.agent),
    ``,
    `Both got these wrong; top-5:`,
    ``,
    listQuestions(summary.neither, (pair) => pair.topFive),
    ``,
    `## The expected trade`,
    ``,
    check(
      ratio !== null && ratio >= 10 && ratio <= 20,
      `the agent spends 10 to 20 times the tokens (${spent}).`,
    ),
    check(
      correctOn(spans, (pair) => pair.agent) >
        correctOn(spans, (pair) => pair.topFive),
      `the agent gets right more of the questions that span documents or need a figure the 5 chunks missed (agent ${correctOn(spans, (pair) => pair.agent)}/${spans.length}, top-5 ${correctOn(spans, (pair) => pair.topFive)}/${spans.length}).`,
    ),
    check(
      correctOn(oneSection, (pair) => pair.topFive) === oneSection.length,
      `top-5 is enough when the answer sits in one section the question names (top-5 ${correctOn(oneSection, (pair) => pair.topFive)}/${oneSection.length}).`,
    ),
    check(
      summary.hybrid.correct >= summary.agent.correct &&
        summary.hybrid.tokens < summary.agent.tokens,
      `a hybrid, top-5 first and the agent when the answer cites no section, scores as well as the agent for fewer tokens (it escalated ${summary.hybrid.escalated} of ${n}, ${summary.hybrid.correct}/${n} correct, ${count(summary.hybrid.tokens)} tokens).`,
    ),
  ].join("\n");
}
