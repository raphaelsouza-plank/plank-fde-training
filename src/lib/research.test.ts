import { describe, expect, it } from "vitest";

import type { Completion, Model, Provider, Usage } from "@/lib/providers";
import { parsePlan, research, type ResearchEvents } from "@/lib/research";

const SMALL: Model = { id: "small", inputPrice: 0.1, outputPrice: 0.5 };
const LARGE: Model = { id: "large", inputPrice: 2, outputPrice: 10 };

type Call = { model: string; system: string; user: string };

/**
 * A provider that never touches the network: it records each call (its model, system
 * prompt and user message) and answers with `script(call, n)`, streamed in two pieces.
 * Every call uses 100 input and 10 output tokens.
 */
function scripted(script: (call: Call, n: number) => string) {
  const calls: Call[] = [];
  const provider: Provider = {
    name: "scripted",
    models: [SMALL, LARGE],
    accepts: [],
    async stream(completion: Completion, events) {
      const call = {
        model: completion.model ?? SMALL.id,
        system: completion.system ?? "",
        user: completion.messages.at(-1)?.content ?? "",
      };
      calls.push(call);
      const reply = script(call, calls.length);
      const half = Math.ceil(reply.length / 2);
      events.text(reply.slice(0, half));
      events.text(reply.slice(half));
      return { inputTokens: 100, outputTokens: 10 };
    },
  };
  return { provider, calls };
}

/** Collects the chain's events. */
function recorder() {
  const steps: string[] = [];
  const texts: string[] = [];
  const spent: { model: string; usage: Usage }[] = [];
  const on: ResearchEvents = {
    step: (message) => steps.push(message),
    text: (delta) => texts.push(delta),
    spend: (model, usage) => spent.push({ model: model.id, usage }),
  };
  return { on, steps, texts, spent };
}

const QUESTION = "How much can a support agent refund without approval?";
const NOTE = "- A support agent can refund up to $200 without approval.";
const ANSWER =
  "A support agent can refund up to $200 without approval [1]. Larger refunds need " +
  "Finance's approval first [1].\n\nSources\n[1] Refunds policy (content/policies/refunds.md)";

/** Plans `plan` on the first call, notes every source, then answers. */
const happyPath = (plan: string) => (call: Call, n: number) =>
  n === 1 ? plan : call.system.startsWith("From the source") ? NOTE : ANSWER;

describe("research", () => {
  it("plans on the small model, then extracts and writes on the large one", async () => {
    const { provider, calls } = scripted(
      happyPath('{"policies": ["refunds"], "searches": []}'),
    );
    const { on, steps, spent } = recorder();
    const result = await research(QUESTION, provider, on);

    expect(steps).toEqual([
      "Planning on small",
      "Reading 1 policy",
      "Extracting facts from 1 source on large",
      "Writing the answer on large",
    ]);
    expect(calls.map((call) => call.model)).toEqual([
      "small",
      "large",
      "large",
    ]);
    // Every call is reported for /cost, with its own model.
    expect(spent).toEqual([
      { model: "small", usage: { inputTokens: 100, outputTokens: 10 } },
      { model: "large", usage: { inputTokens: 100, outputTokens: 10 } },
      { model: "large", usage: { inputTokens: 100, outputTokens: 10 } },
    ]);
    expect(result.plan).toEqual({ policies: ["refunds"], searches: [] });
    expect(result.sources).toEqual([
      expect.objectContaining({
        id: 1,
        title: "Refunds policy",
        ref: "content/policies/refunds.md",
      }),
    ]);
  });

  it("shows the planner every policy, and drops slugs it made up", async () => {
    const { provider, calls } = scripted(
      happyPath('{"policies": ["refunds", "made-up-policy"], "searches": []}'),
    );
    const result = await research(QUESTION, provider, recorder().on);
    expect(calls[0]!.system).toContain(
      "refunds: Refunds, How much a support agent can refund",
    );
    expect(calls[0]!.system).toContain("expenses: Expenses");
    expect(calls[0]!.user).toBe(QUESTION);
    expect(result.plan.policies).toEqual(["refunds"]);
  });

  it("extracts from the policy's text, and writes from numbered notes", async () => {
    const { provider, calls } = scripted(
      happyPath('{"policies": ["refunds"], "searches": []}'),
    );
    await research(QUESTION, provider, recorder().on);
    const [, extract, write] = calls;
    expect(extract!.user).toContain(
      "Source [1]: Refunds policy (content/policies/refunds.md)",
    );
    expect(extract!.user).toContain("up to **$200** without anyone's approval");
    expect(write!.system).toContain(
      "cite its source by number in square brackets",
    );
    expect(write!.system).toContain('End with a "Sources" list');
    expect(write!.user).toContain(
      `Notes from [1] Refunds policy (content/policies/refunds.md):\n${NOTE}`,
    );
  });

  it("streams the answer, with a citation after every fact and a source list", async () => {
    const { provider } = scripted(
      happyPath('{"policies": ["refunds"], "searches": []}'),
    );
    const { on, texts } = recorder();
    const result = await research(QUESTION, provider, on);
    expect(texts.join("")).toBe(ANSWER);
    expect(result.answer).toBe(ANSWER);
    // Every sentence before the source list ends with a citation.
    const [body, list] = result.answer.split("\n\nSources\n");
    for (const sentence of body!.split(/(?<=\.)\s+/)) {
      expect(sentence).toMatch(/\[\d+\]\.$/);
    }
    expect(list).toBe("[1] Refunds policy (content/policies/refunds.md)");
  });

  it("asks again, on the small model, when the plan is not valid JSON", async () => {
    const { provider, calls } = scripted((call, n) =>
      n === 1
        ? "Sure! I'd read the refunds policy."
        : n === 2
          ? '```json\n{"policies": ["refunds"], "searches": []}\n```'
          : call.system.startsWith("From the source")
            ? NOTE
            : ANSWER,
    );
    const { on, steps } = recorder();
    const result = await research(QUESTION, provider, on);
    expect(calls.map((call) => call.model)).toEqual([
      "small",
      "small",
      "large",
      "large",
    ]);
    expect(steps[1]).toBe("The plan was not valid JSON; asking again");
    expect(calls[1]!.user).toContain("Your last reply could not be used");
    expect(calls[1]!.user).toContain("Reply with only the JSON object.");
    expect(result.plan.policies).toEqual(["refunds"]);
  });

  it("gives up when the plan is still not valid JSON, before reading anything", async () => {
    const { provider, calls } = scripted(() => "not json");
    await expect(research(QUESTION, provider, recorder().on)).rejects.toThrow(
      "The reply holds no JSON object.",
    );
    expect(calls).toHaveLength(2);
  });

  it("with a Brave key, reads each search's top result as a numbered source", async () => {
    const { provider, calls } = scripted(
      happyPath('{"policies": ["refunds"], "searches": ["refund laws"]}'),
    );
    const searched: string[] = [];
    const { on, steps } = recorder();
    const result = await research(QUESTION, provider, on, {
      braveSearchApiKey: "BSA-test",
      search: async (query) => {
        searched.push(query);
        return [
          {
            title: "Refund law",
            url: "https://law.example/refunds",
            description: "",
          },
        ];
      },
      read: async (url) => ({
        url,
        title: "Refund law",
        text: "Refunds must be paid within 14 days.",
        truncated: false,
      }),
    });
    expect(searched).toEqual(["refund laws"]);
    expect(steps[1]).toBe("Reading 1 policy and 1 web results");
    expect(result.sources.map((source) => [source.id, source.ref])).toEqual([
      [1, "content/policies/refunds.md"],
      [2, "https://law.example/refunds"],
    ]);
    // One extraction per source, then the answer.
    expect(calls.map((call) => call.model)).toEqual([
      "small",
      "large",
      "large",
      "large",
    ]);
  });

  it("without a Brave key, runs no searches", async () => {
    const { provider } = scripted(
      happyPath('{"policies": ["refunds"], "searches": ["refund laws"]}'),
    );
    const result = await research(QUESTION, provider, recorder().on, {
      search: async () => {
        throw new Error("must not search");
      },
    });
    expect(result.sources).toHaveLength(1);
  });

  it("uses the models it is given, e.g. the small model in both roles", async () => {
    const { provider, calls } = scripted(
      happyPath('{"policies": ["refunds"], "searches": []}'),
    );
    await research(QUESTION, provider, recorder().on, { large: "small" });
    expect(calls.map((call) => call.model)).toEqual([
      "small",
      "small",
      "small",
    ]);
  });
});

describe("parsePlan", () => {
  it("reads the JSON object inside prose or a code fence", () => {
    expect(
      parsePlan(
        'Here:\n```json\n{"policies": ["travel"], "searches": ["x"]}\n```',
      ),
    ).toEqual({ policies: ["travel"], searches: ["x"] });
  });

  it.each([
    ["no object", "nothing here", "holds no JSON object"],
    ["broken JSON", '{"policies": [}', "The JSON is not valid"],
    [
      "too many policies",
      '{"policies": ["a","b","c","d"], "searches": []}',
      "does not match",
    ],
    ["a missing field", '{"policies": []}', "does not match"],
  ])("rejects %s", (_, reply, message) => {
    expect(() => parsePlan(reply)).toThrow(message);
  });
});
