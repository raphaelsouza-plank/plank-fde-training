import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MockLanguageModelV4 } from "ai/test";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { EmailSchema, InvoiceSchema } from "./document-model";
import {
  classify,
  content,
  extract,
  ExtractError,
  fromPath,
  MAX_TEXT_CHARACTERS,
  type Part,
} from "./extract";
import { ReadPageError } from "./web";

/** The prompt a model call gets, as the test model sees it. */
type LanguageModelV4Prompt = Parameters<
  MockLanguageModelV4["doGenerate"]
>[0]["prompt"];

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/** A test model that answers each call with the next of `replies`, and keeps every prompt. */
function scripted(...replies: unknown[]) {
  const prompts: LanguageModelV4Prompt[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      prompts.push(prompt);
      const reply = replies.shift();
      if (reply === undefined) throw new Error("No reply left.");
      return {
        content: [
          {
            type: "text",
            text: typeof reply === "string" ? reply : JSON.stringify(reply),
          },
        ],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
  return { model, prompts };
}

const TotalSchema = z.object({
  vendor: z.string(),
  total: z.number().nullable(),
});

const RECORD = {
  data: { vendor: "Northwind Office Supply", total: 1080 },
  confidence: [
    { field: "vendor", score: 0.97 },
    { field: "total", score: 0.92 },
  ],
};

/** The text of a prompt message, its parts joined. */
function textOf(message: LanguageModelV4Prompt[number]): string {
  return typeof message.content === "string"
    ? message.content
    : message.content
        .map((part) => ("text" in part ? part.text : `[${part.type}]`))
        .join("");
}

describe("extract", () => {
  it("returns the record, the confidence keyed by field, nothing to review and 1 attempt", async () => {
    const { model } = scripted(RECORD);

    const result = await extract(
      { kind: "text", text: "Invoice from Northwind. Total due: $1,080." },
      TotalSchema,
      model,
    );

    expect(result).toEqual({
      data: { vendor: "Northwind Office Supply", total: 1080 },
      confidence: { vendor: 0.97, total: 0.92 },
      review: [],
      attempts: 1,
    });
  });

  it("sends a string where a number belongs back with the reason, and accepts the second answer: exactly 2 calls, an assistant message between them", async () => {
    const miss = {
      data: { vendor: "Northwind Office Supply", total: "$1,080" },
      confidence: RECORD.confidence,
    };
    const { model, prompts } = scripted(miss, RECORD);

    const result = await extract(
      { kind: "text", text: "Total due: $1,080." },
      TotalSchema,
      model,
    );

    expect(result.data.total).toBe(1080);
    expect(result.attempts).toBe(2);
    expect(prompts).toHaveLength(2);
    const second = prompts[1]!.filter((message) => message.role !== "system");
    expect(second.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    // The raw answer goes back as the model's own message, then the reason from Zod.
    expect(textOf(second[1]!)).toBe(JSON.stringify(miss));
    expect(textOf(second[2]!)).toMatch(/^That did not match the schema: /);
    expect(textOf(second[2]!)).toMatch(/expected number, received string/);
    expect(textOf(second[2]!)).toMatch(/data\.total/);
    expect(textOf(second[2]!)).toMatch(/Return the corrected record only\.$/);
  });

  it("sends malformed JSON back with the parser's message", async () => {
    const { model, prompts } = scripted('{"data": {"vendor": ', RECORD);

    await extract({ kind: "text", text: "x" }, TotalSchema, model);

    const reason = textOf(prompts[1]!.at(-1)!);
    expect(reason).toMatch(/^That did not match the schema: .*JSON/);
  });

  it("throws after 3 misses, having made 3 calls", async () => {
    const miss = { data: { vendor: 7, total: 1 }, confidence: [] };
    const { model, prompts } = scripted(miss, miss, miss, RECORD);

    await expect(
      extract({ kind: "text", text: "x" }, TotalSchema, model),
    ).rejects.toThrow(ExtractError);
    expect(prompts).toHaveLength(3);
    // Each miss adds its answer and the reason: 1 + 2 + 2 messages by the third call.
    expect(
      prompts[2]!.filter((message) => message.role !== "system"),
    ).toHaveLength(5);
  });

  it("sends only the reason after an empty answer, since an empty assistant message is rejected", async () => {
    const { model, prompts } = scripted("", RECORD);

    const result = await extract(
      { kind: "text", text: "x" },
      TotalSchema,
      model,
    );

    expect(result.attempts).toBe(2);
    const second = prompts[1]!.filter((message) => message.role !== "system");
    expect(second.map((message) => message.role)).toEqual(["user", "user"]);
    expect(textOf(second[1]!)).toMatch(/^That did not match the schema: /);
  });

  it("treats a reply with no text and no stop as a miss, named by its finish reason, and tries again", async () => {
    const prompts: LanguageModelV4Prompt[] = [];
    const replies = [
      { text: "", finish: "length" as const },
      { text: JSON.stringify(RECORD), finish: "stop" as const },
    ];
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        prompts.push(prompt);
        const reply = replies.shift()!;
        return {
          content: reply.text ? [{ type: "text", text: reply.text }] : [],
          finishReason: { unified: reply.finish, raw: undefined },
          usage,
          warnings: [],
        };
      },
    });

    const result = await extract(
      { kind: "text", text: "x" },
      TotalSchema,
      model,
    );

    expect(result.attempts).toBe(2);
    expect(textOf(prompts[1]!.at(-1)!)).toBe(
      "That did not match the schema: the model stopped without an answer (finish reason: length). Return the corrected record only.",
    );
  });

  it("stops after the attempts it is given", async () => {
    const miss = { data: { vendor: 7, total: 1 }, confidence: [] };
    const { model, prompts } = scripted(miss, RECORD);

    await expect(
      extract({ kind: "text", text: "x" }, TotalSchema, model, {
        attempts: 1,
      }),
    ).rejects.toThrow(/after 1 attempts/);
    expect(prompts).toHaveLength(1);
  });

  it("lists fields under the threshold or without a score for review, keeps scores within 0 to 1 and drops unknown fields", async () => {
    const { model } = scripted({
      data: RECORD.data,
      confidence: [
        { field: "vendor", score: 1.4 },
        { field: "nickname", score: 0.9 },
      ],
    });

    const result = await extract(
      { kind: "text", text: "x" },
      TotalSchema,
      model,
      { threshold: 0.95 },
    );

    expect(result.confidence).toEqual({ vendor: 1 });
    expect(result.review).toEqual(["total"]);
  });

  it("drops confidence for inherited names like toString", async () => {
    const { model } = scripted({
      data: RECORD.data,
      confidence: [
        { field: "vendor", score: 0.9 },
        { field: "toString", score: 0.9 },
        { field: "constructor", score: 0.9 },
      ],
    });

    const result = await extract(
      { kind: "text", text: "x" },
      TotalSchema,
      model,
    );

    expect(Object.keys(result.confidence)).toEqual(["vendor"]);
  });

  it("flags a low score at the default threshold of 0.8", async () => {
    const { model } = scripted({
      data: RECORD.data,
      confidence: [
        { field: "vendor", score: 0.79 },
        { field: "total", score: 0.8 },
      ],
    });

    const result = await extract(
      { kind: "text", text: "x" },
      TotalSchema,
      model,
    );

    expect(result.review).toEqual(["vendor"]);
  });

  it("asks for data and confidence as an array of { field, score }, never a record with open keys", async () => {
    let schema: unknown;
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        schema =
          options.responseFormat?.type === "json"
            ? options.responseFormat.schema
            : undefined;
        return {
          content: [{ type: "text", text: JSON.stringify(RECORD) }],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        };
      },
    });

    // Only the schema sent matters here: the scripted answer is no invoice.
    await extract({ kind: "text", text: "x" }, InvoiceSchema, model, {
      attempts: 1,
    }).catch(() => undefined);

    expect(schema).toMatchObject({
      type: "object",
      required: ["data", "confidence"],
      additionalProperties: false,
      properties: {
        confidence: {
          type: "array",
          items: {
            type: "object",
            required: ["field", "score"],
            additionalProperties: false,
          },
        },
      },
    });
    expect(JSON.stringify(schema)).not.toMatch(
      /"additionalProperties":(true|\{)/,
    );
  });

  it("takes parts content() already made, so a page is read once", async () => {
    const { model, prompts } = scripted(RECORD);
    const parts: Part[] = [
      { type: "text", text: "Page: https://x.test/\n\nHi" },
    ];

    await extract(parts, TotalSchema, model);

    expect(textOf(prompts[0]!.find((m) => m.role === "user")!)).toBe(
      "Page: https://x.test/\n\nHi",
    );
  });

  it("passes a model failure that isn't a schema miss through", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("overloaded");
      },
    });

    await expect(
      extract({ kind: "text", text: "x" }, TotalSchema, model),
    ).rejects.toThrow("overloaded");
  });
});

describe("content", () => {
  /** A fake fetch serving one page, and a lookup that says every host is public. */
  const page = (body: string, type = "text/html") => ({
    fetch: (async () =>
      new Response(body, {
        headers: { "content-type": type },
      })) as unknown as typeof fetch,
    lookup: async () => ["93.184.216.34"],
  });

  it("puts a page's text, without its markup, in a text part under its address", async () => {
    const parts = await content(
      { kind: "url", url: "https://shop.example/order/5521" },
      {
        page: page(
          "<html><head><title>Order</title><script>x()</script></head><body><h1>Order 5521</h1><p>4 chairs &amp; 1 desk</p></body></html>",
        ),
      },
    );

    expect(parts).toEqual([
      {
        type: "text",
        text: "Page: https://shop.example/order/5521\n\nOrder\nOrder 5521\n4 chairs & 1 desk",
      },
    ]);
  });

  it("refuses a private address, as fetchPage does", async () => {
    await expect(
      content({ kind: "url", url: "http://127.0.0.1/admin" }),
    ).rejects.toThrow(ReadPageError);
  });

  it("puts a PDF's bytes in a file part with its media type", async () => {
    const data = new TextEncoder().encode("%PDF-1.7 fake");

    const parts = await content({
      kind: "file",
      data,
      mediaType: "application/pdf",
    });

    expect(parts).toEqual([
      { type: "file", data, mediaType: "application/pdf" },
    ]);
  });

  it("refuses an image over 5 MB before it reaches the model", async () => {
    await expect(
      content({
        kind: "file",
        data: new Uint8Array(5 * 1024 * 1024 + 1),
        mediaType: "image/png",
      }),
    ).rejects.toThrow(/image\/png file can be 5 MB at most/);
  });

  it("cuts text at 20,000 characters", async () => {
    const [part] = await content({ kind: "text", text: "a".repeat(25_000) });

    expect(part).toMatchObject({ type: "text" });
    const text = (part as { text: string }).text;
    expect(text.startsWith("a".repeat(MAX_TEXT_CHARACTERS))).toBe(true);
    expect(text).not.toContain("a".repeat(MAX_TEXT_CHARACTERS + 1));
    expect(text).toMatch(/Cut at 20000 characters/);
  });

  it("sends the parts to the model in the user message", async () => {
    const { model, prompts } = scripted(RECORD);
    const data = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

    await extract(
      { kind: "file", data, mediaType: "image/png" },
      TotalSchema,
      model,
    );

    const user = prompts[0]!.find((message) => message.role === "user")!;
    expect(user.content).toEqual([
      expect.objectContaining({ type: "file", mediaType: "image/png" }),
    ]);
  });
});

describe("fromPath", () => {
  const dir = mkdtempSync(join(tmpdir(), "workbot-extract-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, body: string | Uint8Array) => {
    const path = join(dir, name);
    writeFileSync(path, body);
    return path;
  };

  it.each([
    ["invoice.pdf", "application/pdf"],
    ["form.png", "image/png"],
    ["scan.JPG", "image/jpeg"],
    ["scan.jpeg", "image/jpeg"],
    ["photo.webp", "image/webp"],
  ])("reads %s as a file of type %s", async (name, mediaType) => {
    const source = await fromPath(file(name, new Uint8Array([1, 2, 3])));

    expect(source).toEqual({
      kind: "file",
      data: Buffer.from([1, 2, 3]),
      mediaType,
    });
  });

  it("refuses a file over its limit before reading it", async () => {
    const path = file("huge.webp", new Uint8Array(5 * 1024 * 1024 + 1));

    await expect(fromPath(path)).rejects.toThrow(ExtractError);
  });

  it("reads HTML as its text", async () => {
    const source = await fromPath(
      file("posting.html", "<h1>Backend Engineer</h1><p>Remote, EU</p>"),
    );

    expect(source).toEqual({
      kind: "text",
      text: "Backend Engineer\nRemote, EU",
    });
  });

  it("reads anything else as text", async () => {
    const source = await fromPath(
      file("email-1.eml", "Subject: Broken chairs"),
    );

    expect(source).toEqual({ kind: "text", text: "Subject: Broken chairs" });
  });
});

describe("classify", () => {
  it("names the kind of document in one call", async () => {
    const { model, prompts } = scripted({ kind: "email" });

    const kind = await classify(
      { kind: "text", text: "From: dana@acme.example\nSubject: Broken chairs" },
      model,
    );

    expect(kind).toBe("email");
    expect(prompts).toHaveLength(1);
  });

  it("turns an answer that isn't a kind into an ExtractError that says to give it with --as", async () => {
    const { model } = scripted('{"kind": "recipe"}');

    await expect(classify({ kind: "text", text: "x" }, model)).rejects.toThrow(
      /Couldn't tell what kind of document it is [^]*--as/,
    );
  });

  it("turns a reply with no answer into an ExtractError naming the finish reason", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [],
        finishReason: { unified: "content-filter", raw: "refusal" },
        usage,
        warnings: [],
      }),
    });

    await expect(classify({ kind: "text", text: "x" }, model)).rejects.toThrow(
      "Couldn't tell what kind of document it is (the model stopped without an answer (finish reason: content-filter)). Give it with --as.",
    );
  });

  it("is then followed by an extract with that kind's schema", async () => {
    const email = {
      from: "Dana Reyes <dana@acme.example>",
      to: ["orders@northwind.example"],
      subject: "Order 5521 arrived damaged",
      intent: "complaint",
      actions: ["Send replacements for the 4 broken chairs"],
      urgency: "high",
    };
    const { model } = scripted({
      data: email,
      confidence: Object.keys(email).map((field) => ({ field, score: 0.9 })),
    });

    const result = await extract(
      { kind: "text", text: "x" },
      EmailSchema,
      model,
    );

    expect(result.data.intent).toBe("complaint");
    expect(Object.keys(result.confidence)).toEqual(Object.keys(email));
  });
});
