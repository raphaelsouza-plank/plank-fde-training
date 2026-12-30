import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it } from "vitest";

import { query } from "./db";
import {
  CANDIDATES_DIR,
  chatCandidates,
  customerDocuments,
  documentCandidates,
  fileOf,
  generateOptions,
  kindOf,
  labelOf,
  recentRequests,
  triageCandidates,
  writeCandidates,
} from "./eval-generate";
import { createRequest } from "./requests";

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/** A model that answers every call with `json`, as a structured-output reply. */
function answers(json: (call: number) => unknown) {
  let call = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: JSON.stringify(json(call++)) }],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    }),
  });
}

describe("generateOptions", () => {
  it("reads the task and the count", () => {
    expect(generateOptions(["--task", "triage", "--count", "30"])).toEqual({
      task: "triage",
      count: 30,
    });
  });

  it.each([
    [
      ["--task", "chat", "--count", "0"],
      /--count is a whole number from 1 to 30/,
    ],
    [
      ["--task", "chat", "--count", "31"],
      /--count is a whole number from 1 to 30/,
    ],
    [
      ["--task", "chat", "--count", "2.5"],
      /--count is a whole number from 1 to 30/,
    ],
    [["--task", "chat", "--count=-1"], /--count is a whole number/],
    [
      ["--task", "answers", "--count", "2"],
      /--task is one of chat, triage, extract/,
    ],
    [["--count", "2"], /--task is one of/],
    [["--task", "chat", "--out", "content/eval"], /Usage: pnpm eval:generate/],
  ])("refuses %j", (args, message) => {
    expect(() => generateOptions(args)).toThrow(message);
  });
});

describe("chatCandidates", () => {
  it("reads one candidate per customer-facing document: the 20 of faq and policies", async () => {
    const documents = customerDocuments(20);
    expect(documents).toHaveLength(20);
    expect(customerDocuments(2)).toEqual(documents.slice(0, 2));
    expect(() => customerDocuments(21)).toThrow(
      "Only 20 documents can seed chat cases; --count 21 needs 21.",
    );
    expect(new Set(documents.map((d) => d.section))).toEqual(
      new Set(["faq", "policies"]),
    );

    const model = answers(() => ({
      question: "How much can I refund?",
      criteria: ["Says 200 dollars."],
      mustNotContain: ["$500"],
    }));
    const candidates = await chatCandidates(documents.slice(0, 2), model);
    expect(candidates).toEqual([
      expect.objectContaining({
        id: documents[0]!.slug,
        kind: "answer",
        source: "synthetic",
        smoke: false,
      }),
      expect.objectContaining({ id: documents[1]!.slug }),
    ]);
    expect(JSON.stringify(model.doGenerateCalls[0]!.prompt)).toContain(
      documents[0]!.slug,
    );
  });
});

describe("triageCandidates", () => {
  beforeEach(async () => {
    await query("DELETE FROM requests");
  });

  it("labels the candidates with the teams and the priorities in turn", () => {
    expect([0, 1, 2, 5, 6].map(labelOf)).toEqual([
      { team: "engineering", priority: "low" },
      { team: "design", priority: "medium" },
      { team: "product", priority: "high" },
      { team: "support", priority: "medium" },
      { team: "engineering", priority: "high" },
    ]);
  });

  it("takes the most recent requests with a body, and refuses a count it can't fill", async () => {
    await createRequest({
      title: "Old",
      details: "Old body",
      team: "design",
      priority: "low",
    });
    await createRequest({
      title: "No body",
      details: "",
      team: "design",
      priority: "low",
    });
    await createRequest({
      title: "New",
      details: "New body",
      team: "design",
      priority: "low",
    });
    expect(await recentRequests(2)).toEqual([
      { title: "New", details: "New body" },
      { title: "Old", details: "Old body" },
    ]);
    await expect(recentRequests(3)).rejects.toThrow(
      "Only 2 request(s) have a body; --count 3 needs 3.",
    );
  });

  it("writes one message a request, each with its label and the source trace", async () => {
    const model = answers((call) => ({
      message: `Message number ${call + 1}.`,
    }));
    const candidates = await triageCandidates(
      [
        { title: "A", details: "a" },
        { title: "B", details: "b" },
      ],
      model,
    );
    expect(candidates).toEqual([
      {
        id: "triage-1",
        message: "Message number 1.",
        team: "engineering",
        priority: "low",
        source: "trace",
        smoke: false,
      },
      {
        id: "triage-2",
        message: "Message number 2.",
        team: "design",
        priority: "medium",
        source: "trace",
        smoke: false,
      },
    ]);
  });
});

describe("documentCandidates", () => {
  it("writes invoices, emails, letters, job postings and contracts in turn, an email as text", () => {
    expect([0, 1, 2, 3, 4, 5].map(kindOf)).toEqual([
      "invoice",
      "email",
      "letter",
      "job_posting",
      "contract",
      "invoice",
    ]);
    expect(fileOf("email", 1)).toBe("email-g2.txt");
    expect(fileOf("job_posting", 3)).toBe("job-posting-g4.html");
  });

  it("keeps each document with the record it should be read as", async () => {
    const model = answers(() => ({
      document: "<html>Invoice</html>",
      record: {
        vendor: "Acme",
        vendorEmail: null,
        vendorPhone: null,
        number: "INV-1",
        issueDate: null,
        dueDate: null,
        currency: "USD",
        subtotal: null,
        tax: null,
        total: 100,
        lines: [],
        terms: "Net 30",
      },
    }));
    expect(await documentCandidates(1, model)).toEqual({
      cases: [
        expect.objectContaining({
          file: "invoice-g1.html",
          kind: "invoice",
          fields: expect.objectContaining({ vendor: "Acme", total: 100 }),
          source: "synthetic",
          smoke: false,
        }),
      ],
      files: [{ file: "invoice-g1.html", text: "<html>Invoice</html>" }],
    });
  });
});

describe("writeCandidates", () => {
  it("writes the cases and the documents' files into the folder, by the generator's own names", async () => {
    const dir = await mkdtemp(join(tmpdir(), "candidates-"));
    const path = await writeCandidates(
      "extract",
      [{ file: "invoice-g1.html" }],
      [{ file: "invoice-g1.html", text: "<html></html>" }],
      dir,
    );
    expect(path).toBe(join(dir, "extract.json"));
    expect((await readdir(dir)).sort()).toEqual([
      "extract.json",
      "invoice-g1.html",
    ]);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual([
      { file: "invoice-g1.html" },
    ]);
  });

  it("writes into content/eval/candidates by default, a folder git ignores", () => {
    expect(CANDIDATES_DIR).toBe("content/eval/candidates");
    expect(
      execFileSync("git", ["check-ignore", `${CANDIDATES_DIR}/chat.json`], {
        encoding: "utf8",
      }).trim(),
    ).toBe(`${CANDIDATES_DIR}/chat.json`);
  });
});
