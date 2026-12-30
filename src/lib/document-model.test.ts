import { generateText, Output } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  DOCUMENT_KINDS,
  documentSchemas,
  EMAIL_INTENTS,
  EmailSchema,
  JobPostingSchema,
  WORKPLACES,
  type Contract,
  type Email,
  type Invoice,
  type JobPosting,
  type Letter,
} from "./document-model";
import { PRIORITIES } from "./request-model";

type JsonSchema = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  enum?: unknown[];
};

/** Every object in a JSON Schema, with its path, nested ones included. */
function objects(schema: JsonSchema, path = "$"): [string, JsonSchema][] {
  const found: [string, JsonSchema][] = [];
  if (schema.properties) found.push([path, schema]);
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    found.push(...objects(child, `${path}.${key}`));
  }
  if (schema.items) found.push(...objects(schema.items, `${path}[]`));
  for (const option of schema.anyOf ?? []) found.push(...objects(option, path));
  return found;
}

const jsonSchema = (kind: keyof typeof documentSchemas) =>
  z.toJSONSchema(documentSchemas[kind]) as JsonSchema;

const INVOICE: Invoice = {
  vendor: "Northwind Office Supply",
  vendorEmail: null,
  vendorPhone: null,
  number: "INV-2026-0412",
  issueDate: "2026-10-01",
  dueDate: "2026-10-31",
  currency: "USD",
  lines: [
    {
      description: "Ergonomic chair",
      quantity: 4,
      unitPrice: 250,
      amount: 1000,
    },
  ],
  subtotal: 1000,
  tax: 80,
  total: 1080,
  terms: "Net 30",
};

const EMAIL: Email = {
  from: "Dana Reyes <dana@acme.example>",
  to: ["Orders <orders@northwind.example>"],
  subject: "Order 5521 arrived damaged",
  intent: "complaint",
  actions: ["Send replacements for the 4 broken chairs"],
  urgency: "high",
};

const LETTER: Letter = {
  from: "Sam Lee",
  to: "Human Resources",
  date: "2026-11-02",
  subject: "Address change form",
  summary: "Sam Lee moved and asks HR to update the payroll address.",
  fields: [
    { label: "New address", value: "12 Elm St, Springfield" },
    { label: "Phone", value: null },
  ],
  requested: ["Update the payroll address by 2026-11-15"],
};

const POSTING: JobPosting = {
  title: "Senior Backend Engineer",
  company: "Acme",
  location: "Remote, EU",
  salary: { min: 70000, max: 90000, currency: "EUR", period: "year" },
  requirements: ["5 years of TypeScript"],
  responsibilities: ["Own the billing service"],
  workplace: "remote",
};

const CONTRACT: Contract = {
  title: "Supply Agreement",
  parties: [
    { name: "Acme Supplies Co.", role: "Supplier" },
    { name: "Fieldstone Supply", role: "Customer" },
  ],
  effectiveDate: "2027-01-01",
  endDate: "2027-12-31",
  renewal:
    "Renews for one-year terms unless either party gives 60 days' notice",
  obligations: [
    { party: "Acme Supplies Co.", duties: ["Deliver within 10 days"] },
  ],
  terminationNotice: "30 days' written notice",
  terminationCauses: ["Material breach"],
  governingLaw: "California",
  changes: [
    { kind: "deletion", text: "Delaware" },
    { kind: "insertion", text: "California" },
  ],
};

describe("documentSchemas", () => {
  it("has a schema for each of the 5 kinds, keyed by kind", () => {
    expect(Object.keys(documentSchemas)).toEqual([...DOCUMENT_KINDS]);
    expect(DOCUMENT_KINDS).toEqual([
      "invoice",
      "email",
      "letter",
      "job_posting",
      "contract",
    ]);
  });

  it("accepts a full record of each kind", () => {
    expect(documentSchemas.invoice.parse(INVOICE)).toEqual(INVOICE);
    expect(documentSchemas.email.parse(EMAIL)).toEqual(EMAIL);
    expect(documentSchemas.letter.parse(LETTER)).toEqual(LETTER);
    expect(documentSchemas.job_posting.parse(POSTING)).toEqual(POSTING);
    expect(documentSchemas.contract.parse(CONTRACT)).toEqual(CONTRACT);
  });

  it("refuses a contract whose fields still carry a change mark, nested ones included, but not its changes", () => {
    const marked = [
      { governingLaw: "[-Delaware-][+California+]" },
      { title: "Supply [+and Services +]Agreement" },
      { parties: [{ name: "Acme", role: "[-Seller-]Supplier" }] },
      { terminationCauses: ["Breach [+after 30 days+]"] },
    ];
    for (const fields of marked) {
      const result = documentSchemas.contract.safeParse({
        ...CONTRACT,
        ...fields,
      });
      expect(result.success, JSON.stringify(fields)).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(Object.keys(fields));
      expect(result.error?.issues[0]?.message).toContain(
        "still carries a change mark",
      );
    }
    // Plain brackets aren't a change, and the changes list holds the marked texts.
    expect(
      documentSchemas.contract.safeParse({
        ...CONTRACT,
        title: "Supply Agreement [Draft] - v2 (+ annex)",
      }).success,
    ).toBe(true);
  });

  it.each(DOCUMENT_KINDS)("has the fields the %s kind names", (kind) => {
    const fields = {
      invoice: [
        "vendor",
        "vendorEmail",
        "vendorPhone",
        "number",
        "issueDate",
        "dueDate",
        "currency",
        "lines",
        "subtotal",
        "tax",
        "total",
        "terms",
      ],
      email: ["from", "to", "subject", "intent", "actions", "urgency"],
      letter: [
        "from",
        "to",
        "date",
        "subject",
        "summary",
        "fields",
        "requested",
      ],
      job_posting: [
        "title",
        "company",
        "location",
        "salary",
        "requirements",
        "responsibilities",
        "workplace",
      ],
      contract: [
        "title",
        "parties",
        "effectiveDate",
        "endDate",
        "renewal",
        "obligations",
        "terminationNotice",
        "terminationCauses",
        "governingLaw",
        "changes",
      ],
    }[kind];
    expect(Object.keys(documentSchemas[kind].shape)).toEqual(fields);
  });

  it.each(DOCUMENT_KINDS)(
    "describes every %s field, nested ones included, for the model",
    (kind) => {
      for (const [path, object] of objects(jsonSchema(kind))) {
        for (const [key, field] of Object.entries(object.properties!)) {
          const description =
            field.description ??
            field.anyOf?.find((o) => o.description)?.description;
          // A rule in words, not a label: a few words, and more than the field's name.
          expect(description, `${path}.${key}`).toMatch(/(\w+\W+){3,}\w/);
          expect(description!.toLowerCase(), `${path}.${key}`).not.toBe(
            key.toLowerCase(),
          );
        }
      }
    },
  );

  it.each(DOCUMENT_KINDS)(
    "makes every %s field required, and nullable rather than optional, for strict mode",
    (kind) => {
      for (const [path, object] of objects(jsonSchema(kind))) {
        expect(object.required?.sort(), path).toEqual(
          Object.keys(object.properties!).sort(),
        );
        expect(object.additionalProperties, path).toBe(false);
      }
    },
  );

  it("asks for every date as YYYY-MM-DD and keeps it as a string", () => {
    const dates = [
      ["invoice", "issueDate"],
      ["invoice", "dueDate"],
      ["letter", "date"],
    ] as const;
    for (const [kind, key] of dates) {
      const field = jsonSchema(kind).properties![key]!;
      expect(field.description, `${kind}.${key}`).toContain("YYYY-MM-DD");
      expect(field.type).toEqual(["string", "null"]);
      expect(field).not.toHaveProperty("format");
      expect(field).not.toHaveProperty("pattern");
    }
    // No date constraint: what the model writes is kept as text, never rejected.
    expect(
      documentSchemas.letter.parse({ ...LETTER, date: "October 1, 2026" }).date,
    ).toBe("October 1, 2026");
  });
});

describe("the enum definitions", () => {
  const described = (schema: z.ZodObject, key: string): string =>
    schema.shape[key]!.description ?? "";

  it("define every email intent, urgency and workplace value by name", () => {
    for (const intent of EMAIL_INTENTS) {
      expect(described(EmailSchema, "intent")).toMatch(
        new RegExp(`^${intent}: `, "m"),
      );
    }
    for (const urgency of PRIORITIES) {
      expect(described(EmailSchema, "urgency")).toMatch(
        new RegExp(`^${urgency}: `, "m"),
      );
    }
    for (const workplace of WORKPLACES) {
      expect(described(JobPostingSchema, "workplace")).toMatch(
        new RegExp(`^${workplace}: `, "m"),
      );
    }
  });

  it("call an email about something that went wrong a complaint, even when it asks for a fix or a replacement", () => {
    const complaint = described(EmailSchema, "intent")
      .split("\n")
      .find((line) => line.startsWith("complaint: "))!;
    expect(complaint).toMatch(/went wrong/);
    expect(complaint).toMatch(/damaged/);
    expect(complaint).toMatch(
      /stays a complaint when the email also asks for a fix, a refund, a replacement/,
    );
    const request = described(EmailSchema, "intent")
      .split("\n")
      .find((line) => line.startsWith("request: "))!;
    expect(request).toMatch(/nothing has gone wrong/);
  });
});

describe("a model filling a schema", () => {
  it("returns a parsed record through Output.object, as any provider's would", async () => {
    let sent: unknown;
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        sent = options.responseFormat;
        return {
          content: [{ type: "text", text: JSON.stringify(EMAIL) }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: {
              total: 10,
              noCache: 10,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 20, text: 20, reasoning: undefined },
          },
          warnings: [],
        };
      },
    });

    const { output } = await generateText({
      model,
      output: Output.object({ schema: documentSchemas.email }),
      prompt:
        "The chairs from order 5521 arrived broken. Please send replacements.",
    });

    expect(output).toEqual(EMAIL);
    expect(sent).toMatchObject({
      type: "json",
      schema: { properties: { intent: { enum: [...EMAIL_INTENTS] } } },
    });
  });
});
