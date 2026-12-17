import type { UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import {
  compact,
  fitContext,
  sizeOf,
  SUMMARY_INPUT_BUDGET,
  summaryNote,
  TOOL_TEXT_IN_SUMMARY,
  transcriptOf,
} from "./context";

let n = 0;
const user = (text: string): UIMessage => ({
  id: `u${n++}`,
  role: "user",
  parts: [{ type: "text", text }],
});
const assistant = (
  text: string,
  extra: UIMessage["parts"] = [],
): UIMessage => ({
  id: `a${n++}`,
  role: "assistant",
  parts: [...extra, { type: "text", text }],
});
/** A finished read_url call whose result is `output`. */
const pageRead = (url: string, output: string) =>
  ({
    type: "tool-read_url",
    toolCallId: `call-${n++}`,
    state: "output-available",
    input: { url },
    output,
  }) as UIMessage["parts"][number];
const thinking = {
  type: "reasoning",
  text: "",
  providerMetadata: { anthropic: { signature: "sig" } },
} as UIMessage["parts"][number];

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/** A fake small model that writes `summary`. */
function summarizer(summary = "The person is planning the Lisbon offsite.") {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: summary }],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    }),
  });
}

/** What the fake model was sent, as one string. */
const sent = (model: MockLanguageModelV4) =>
  JSON.stringify(model.doGenerateCalls[0]!.prompt);

describe("sizeOf", () => {
  it("counts a large tool result, not just the text", () => {
    const small = assistant("Here is the page.");
    const large = assistant("Here is the page.", [
      pageRead("https://example.com", "x".repeat(40_000)),
    ]);
    expect(sizeOf(large) - sizeOf(small)).toBeGreaterThan(10_000);
  });
});

describe("fitContext", () => {
  const history = [
    user("My project is BLUEFIN."),
    assistant("Noted."),
    user("Read this page."),
    assistant("Done.", [pageRead("https://a.example", "y".repeat(40_000))]),
    user("And this one."),
    assistant("Done.", [pageRead("https://b.example", "z".repeat(4_000))]),
    user("What is my project?"),
  ];

  it("hands a history within budget back untouched", () => {
    const { kept, dropped } = fitContext(history, 1_000_000);
    expect(kept).toBe(history);
    expect(dropped).toEqual([]);
  });

  it("over budget, keeps the first message and the newest that fit, and hands back the rest", () => {
    const { kept, dropped } = fitContext(history, 2_000);

    expect(kept[0]).toBe(history[0]);
    expect(kept.at(-1)).toBe(history.at(-1));
    expect(kept).toEqual([history[0], history[4], history[5], history[6]]);
    expect(dropped).toEqual([history[1], history[2], history[3]]);
  });

  it("cuts between turns: the kept run starts at a person's message", () => {
    // Room for the last two messages only: the reply before the question goes too.
    const { kept } = fitContext(
      history,
      sizeOf(history[0]!) + sizeOf(history[6]!) + sizeOf(history[5]!),
    );
    expect(kept.slice(1).map((m) => m.role)).toEqual(["user"]);
    expect(kept.at(-1)).toBe(history[6]);
  });

  it("keeps the latest message even when it alone is over budget", () => {
    const { kept } = fitContext(history, 1);
    expect(kept).toEqual([history[0], history[6]]);
  });
});

describe("transcriptOf", () => {
  it("shows tool results cut to 500 characters, so a fact a tool returned survives", () => {
    const transcript = transcriptOf([
      user("Read the travel policy."),
      assistant("The cap is in there.", [
        pageRead(
          "https://intranet.example/travel",
          `The hotel cap is $200 a night. ${"filler ".repeat(500)}`,
        ),
      ]),
    ]);
    expect(transcript).toContain("The person: Read the travel policy.");
    expect(transcript).toContain("WorkBot used read_url");
    expect(transcript).toContain("The hotel cap is $200 a night.");
    const toolLine = transcript
      .split("\n")
      .find((l) => l.includes("read_url"))!;
    expect(toolLine.length).toBeLessThan(2 * TOOL_TEXT_IN_SUMMARY + 100);
  });

  it("over its own budget, keeps the newest part and says the rest was omitted", () => {
    const lines = Array.from({ length: 2_000 }, (_, i) =>
      user(`Message ${i}: ${"word ".repeat(20)}`),
    );
    const transcript = transcriptOf(lines);
    expect(
      transcript.startsWith(
        "[The earlier part of the conversation was omitted.]",
      ),
    ).toBe(true);
    expect(transcript).toContain("Message 1999:");
    expect(transcript).not.toContain("Message 0:");
    expect(transcript.length / 4).toBeLessThanOrEqual(
      SUMMARY_INPUT_BUDGET + 20,
    );
  });
});

describe("compact", () => {
  const history = [
    user("I'm planning the Lisbon offsite."),
    assistant("Great.", [thinking]),
    user("Read the venue page."),
    assistant("Read it.", [
      thinking,
      pageRead("https://venue.example", "v".repeat(40_000)),
    ]),
    user("Book it?"),
    assistant("Sure.", [thinking]),
    user("What city again?"),
  ];

  it("within budget: the messages as they came, thinking included, and no model call", async () => {
    const model = vi.fn(() => summarizer());
    const result = await compact(history, model, { budget: 1_000_000 });
    expect(result).toEqual({ messages: history, summary: null, next: null });
    expect(model).not.toHaveBeenCalled();
  });

  it("within budget with a previous summary: still no call, no summary and nothing to keep", async () => {
    const model = vi.fn(() => summarizer());
    const result = await compact(history, model, {
      budget: 1_000_000,
      previous: { text: "Old.", through: history[1]!.id },
    });
    expect(result).toEqual({ messages: history, summary: null, next: null });
    expect(model).not.toHaveBeenCalled();
  });

  it("over budget: summarizes only what was dropped, and strips the kept replies' thinking", async () => {
    const model = summarizer();
    const { messages, summary } = await compact(history, () => model, {
      budget: 1_000,
    });

    expect(summary).toBe("The person is planning the Lisbon offsite.");
    expect(messages.map((m) => m.id)).toEqual([
      history[0]!.id,
      history[4]!.id,
      history[5]!.id,
      history[6]!.id,
    ]);
    for (const message of messages) {
      expect(message.parts.some((part) => part.type === "reasoning")).toBe(
        false,
      );
    }
    // The summarizer read the dropped messages, not the kept ones.
    const prompt = sent(model);
    expect(prompt).toContain("Read the venue page.");
    expect(prompt).not.toContain("What city again?");
    expect(prompt).not.toContain("I'm planning the Lisbon offsite.");
  });

  it("still sends the kept messages when the summary fails, and reports why", async () => {
    const onError = vi.fn();
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("model down");
      },
    });
    const { messages, summary } = await compact(history, () => failing, {
      budget: 1_000,
      onError,
    });
    expect(summary).toBeNull();
    expect(messages.at(-1)!.id).toBe(history[6]!.id);
    expect(onError).toHaveBeenCalledOnce();
  });

  // With a budget of 1,000, history[1..3] are dropped (see the test above).
  const dropped = history.slice(1, 4);

  it("over budget, hands back the summary to keep, ending at the last dropped message", async () => {
    const { next } = await compact(history, () => summarizer(), {
      budget: 1_000,
    });
    expect(next).toEqual({
      text: "The person is planning the Lisbon offsite.",
      through: dropped.at(-1)!.id,
    });
  });

  it("reuses a summary that already covers every dropped message, with no call", async () => {
    const model = vi.fn(() => summarizer());
    const previous = {
      text: "Lisbon, venue read.",
      through: dropped.at(-1)!.id,
    };
    const result = await compact(history, model, { budget: 1_000, previous });
    expect(model).not.toHaveBeenCalled();
    expect(result.summary).toBe("Lisbon, venue read.");
    expect(result.next).toBeNull();
    expect(result.messages.map((m) => m.id)).toEqual(
      [0, 4, 5, 6].map((i) => history[i]!.id),
    );
  });

  it("folds only the newly dropped messages into the previous summary, in one call", async () => {
    const model = summarizer("Lisbon offsite; the venue page was read.");
    const previous = {
      text: "The person is planning the Lisbon offsite.",
      through: dropped[0]!.id,
    };
    const result = await compact(history, () => model, {
      budget: 1_000,
      previous,
    });

    expect(model.doGenerateCalls).toHaveLength(1);
    const prompt = sent(model);
    expect(prompt).toContain("<summary>");
    expect(prompt).toContain("The person is planning the Lisbon offsite.");
    expect(prompt).toContain("Read the venue page.");
    // The message the previous summary already covers isn't sent again.
    expect(prompt).not.toContain("Great.");
    expect(result.summary).toBe("Lisbon offsite; the venue page was read.");
    expect(result.next).toEqual({
      text: "Lisbon offsite; the venue page was read.",
      through: dropped.at(-1)!.id,
    });
  });

  it("rebuilds from every dropped message when the history no longer holds the previous summary's end", async () => {
    const model = summarizer();
    const previous = { text: "A chat about Porto.", through: "edited-away" };
    const result = await compact(history, () => model, {
      budget: 1_000,
      previous,
    });

    expect(model.doGenerateCalls).toHaveLength(1);
    const prompt = sent(model);
    expect(prompt).not.toContain("A chat about Porto.");
    expect(prompt).not.toContain("<summary>");
    expect(prompt).toContain("Great.");
    expect(prompt).toContain("Read the venue page.");
    expect(result.next!.through).toBe(dropped.at(-1)!.id);
  });

  it("on a failed call, goes on with the previous summary and keeps nothing new", async () => {
    const onError = vi.fn();
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("model down");
      },
    });
    const previous = { text: "Lisbon offsite.", through: dropped[0]!.id };
    const result = await compact(history, () => failing, {
      budget: 1_000,
      previous,
      onError,
    });
    expect(onError).toHaveBeenCalledOnce();
    expect(result.summary).toBe("Lisbon offsite.");
    expect(result.next).toBeNull();
  });

  it("on a failed call, uses no summary when the previous one no longer applies", async () => {
    const failing = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("model down");
      },
    });
    const result = await compact(history, () => failing, {
      budget: 1_000,
      previous: { text: "A chat about Porto.", through: "edited-away" },
      onError: () => {},
    });
    expect(result.summary).toBeNull();
    expect(result.next).toBeNull();
  });

  it("keeps nothing new when the model answers with an empty summary", async () => {
    const previous = { text: "Lisbon offsite.", through: dropped[0]!.id };
    const result = await compact(history, () => summarizer("  "), {
      budget: 1_000,
      previous,
    });
    expect(result.summary).toBe("Lisbon offsite.");
    expect(result.next).toBeNull();
  });
});

describe("summaryNote", () => {
  it("says the summary is the model's account, not the messages", () => {
    const note = summaryNote("The person is planning <b>Lisbon</b>.");
    expect(note.startsWith("Earlier in this conversation")).toBe(true);
    expect(note).toContain("a summary written by a model, not the messages");
    expect(note).toContain("The person is planning bLisbon/b.");
  });
});
