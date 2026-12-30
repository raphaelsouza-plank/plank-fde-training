import { z } from "zod";

import { PRIORITIES } from "./request-model.ts";

/**
 * The document model: what WorkBot reads out of a document, one schema per kind
 * (`documentSchemas`, keyed by `DocumentKind`). The schemas are what a model fills in
 * through `Output.object`, so every field carries a description in words the model can
 * apply, and those descriptions are the only place the rules for each value live.
 *
 * They are written so one schema works on every provider: every field is required and a
 * value a document may not state is nullable, never optional (OpenAI sends the schema with
 * `strict: true`, and @ai-sdk/anthropic's default `structuredOutputMode: "auto"` uses the
 * structured-outputs API where the model has it and a JSON tool elsewhere). Dates are
 * strings the model writes as YYYY-MM-DD: a schema constraint can't turn "October 1, 2026"
 * into a date, but the model can. No database or server code, so any module may import it.
 */

/** The kinds of document WorkBot reads. */
export const DOCUMENT_KINDS = [
  "invoice",
  "email",
  "letter",
  "job_posting",
  "contract",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** A date the document states, as YYYY-MM-DD, or null when `unstated`. */
function date(what: string, unstated = "the document doesn't state it") {
  return z
    .string()
    .nullable()
    .describe(
      `${what}, written as YYYY-MM-DD (e.g. "October 1, 2026" becomes 2026-10-01), ` +
        `or null when ${unstated}.`,
    );
}

/** An amount of money as a plain number, or null. */
function amount(what: string) {
  return z
    .number()
    .nullable()
    .describe(
      `${what}, as a plain number in the document's currency, without symbols or ` +
        'thousands separators (e.g. "$1,250.00" becomes 1250), or null when the ' +
        "document doesn't state it.",
    );
}

const currency = z
  .string()
  .nullable()
  .describe(
    'The three-letter ISO 4217 code of the currency, e.g. USD for "$" or "US dollars", ' +
      "EUR for €, BRL for R$; null when the document doesn't make it clear.",
  );

export const InvoiceLineSchema = z.object({
  description: z
    .string()
    .describe("What this line charges for, as the invoice words it."),
  quantity: z
    .number()
    .nullable()
    .describe("How many units, or null when the line states none."),
  unitPrice: amount("The price of one unit"),
  amount: amount("The line's total"),
});

export const InvoiceSchema = z.object({
  vendor: z
    .string()
    .describe(
      "The name of the company or person who sent the invoice and is owed.",
    ),
  vendorEmail: z
    .string()
    .nullable()
    .describe(
      "The vendor's email address exactly as printed, or null when the invoice shows none.",
    ),
  vendorPhone: z
    .string()
    .nullable()
    .describe(
      "The vendor's phone number exactly as printed, or null when the invoice shows none.",
    ),
  number: z
    .string()
    .nullable()
    .describe(
      'The invoice number exactly as printed, e.g. "INV-2026-0412", or null.',
    ),
  issueDate: date("The date the invoice was issued"),
  dueDate: date(
    "The date payment is due",
    "the invoice gives only terms (e.g. Net 30) or no due date",
  ),
  currency,
  lines: z
    .array(InvoiceLineSchema)
    .describe("Every line item, in the order the invoice lists them."),
  subtotal: amount("The total before tax"),
  tax: amount("The tax charged, in all"),
  total: amount("The amount due, tax included"),
  terms: z
    .string()
    .nullable()
    .describe(
      'The payment terms as written, e.g. "Net 30" or "Due on receipt", late fees ' +
        "included, or null.",
    ),
});

/** What an email is for, each value defined so that exactly one applies. */
export const EMAIL_INTENTS = [
  "complaint",
  "request",
  "question",
  "update",
] as const;

export const EmailSchema = z.object({
  from: z
    .string()
    .describe('The sender, as "Name <address>" when both are given.'),
  to: z
    .array(z.string())
    .describe(
      'Every recipient in To, as "Name <address>" when both are given; empty if none is shown.',
    ),
  subject: z
    .string()
    .nullable()
    .describe("The subject line without Re: or Fwd:, or null."),
  intent: z
    .enum(EMAIL_INTENTS)
    .describe(
      [
        "Why the sender wrote, the first that applies:",
        "complaint: something already went wrong (damaged, late, missing, wrong, broken, billed twice, poor service) and the sender is unhappy about it. It stays a complaint when the email also asks for a fix, a refund, a replacement or a call: the request is the remedy for what went wrong.",
        "request: the sender asks for something new to be done, made, sent or approved, and nothing has gone wrong.",
        "question: the sender only wants information or an answer, and asks for no action.",
        "update: the sender informs (a confirmation, a status, an announcement, a thank-you) and asks for nothing.",
      ].join("\n"),
    ),
  actions: z
    .array(z.string())
    .describe(
      "Each thing the sender asks the reader to do, one short imperative sentence each, " +
        'e.g. "Send replacements for the 4 broken chairs"; empty when nothing is asked.',
    ),
  urgency: z
    .enum(PRIORITIES)
    .describe(
      [
        "How soon the reader must act, from the deadline and effect the email states:",
        "urgent: work or a customer is stopped right now, or a deadline is today.",
        "high: something is blocked with no workaround, or the deadline is within a few days.",
        "medium: a normal email, or a problem with a workaround; the default when nothing says otherwise.",
        "low: no deadline and nothing blocked, e.g. a nice-to-have or an FYI.",
      ].join("\n"),
    ),
});

export const LetterFieldSchema = z.object({
  label: z
    .string()
    .describe("The field's label as printed on the form, e.g. Date of birth."),
  value: z
    .string()
    .nullable()
    .describe(
      "What was filled in, copied as written, except a date, which becomes YYYY-MM-DD; null when left blank.",
    ),
});

export const LetterSchema = z.object({
  from: z
    .string()
    .nullable()
    .describe(
      "Who wrote or filled it in: a person, with their organization when given, or null.",
    ),
  to: z
    .string()
    .nullable()
    .describe("Who it is addressed to, or null when it names no one."),
  date: date("The date written on the letter or form"),
  subject: z
    .string()
    .nullable()
    .describe(
      "The subject line or the form's title, or null when there is neither.",
    ),
  summary: z
    .string()
    .describe(
      "What it says, in two or three plain sentences, without the greeting or sign-off.",
    ),
  fields: z
    .array(LetterFieldSchema)
    .describe(
      "For a filled form, every field in the order printed, blank ones included; for a letter, empty.",
    ),
  requested: z
    .array(z.string())
    .describe(
      "Each thing the writer asks the reader to do or send, one short imperative " +
        "sentence each, with any deadline; empty when nothing is asked.",
    ),
});

export const SalarySchema = z.object({
  min: amount("The lowest pay offered"),
  max: amount(
    "The highest pay offered; the same as min when one figure is given",
  ),
  currency,
  period: z
    .enum(["hour", "day", "month", "year"])
    .nullable()
    .describe(
      'What the pay is for: per hour, day, month or year ("annual" and "/yr" are year), or null.',
    ),
});

/** Where the work is done, each value defined so that exactly one applies. */
export const WORKPLACES = ["onsite", "hybrid", "remote"] as const;

export const JobPostingSchema = z.object({
  title: z.string().describe("The job title as posted."),
  company: z
    .string()
    .nullable()
    .describe("The hiring company, or null when it isn't named."),
  location: z
    .string()
    .nullable()
    .describe(
      'The city and country, or the region a remote job is open to (e.g. "Remote, EU"), or null.',
    ),
  salary: SalarySchema.nullable().describe(
    "The pay range, or null when the posting gives no figure.",
  ),
  requirements: z
    .array(z.string())
    .describe(
      "What a candidate must or should have (skills, years, degrees, languages), one each.",
    ),
  responsibilities: z
    .array(z.string())
    .describe("What the person will do in the job, one each."),
  workplace: z
    .enum(WORKPLACES)
    .nullable()
    .describe(
      [
        "Where the work is done:",
        "onsite: at the employer's office or site every working day.",
        "hybrid: some days at the office and some from home, on a set or flexible split.",
        "remote: entirely from home or anywhere, with no office days required, even when an office exists.",
        "null when the posting doesn't say.",
      ].join("\n"),
    ),
});

/** A tracked change as docxText writes it: [+inserted+] or [-deleted-]. */
export const CHANGE_MARK = /\[\+[\s\S]*?\+\]|\[-[\s\S]*?-\]/;

const ACCEPTED =
  "as the contract reads with its tracked changes accepted: text inside [+…+] is in, " +
  "text inside [-…-] is out, and neither mark is ever copied";

export const PartySchema = z.object({
  name: z.string().describe("The party's name as the contract gives it."),
  role: z
    .string()
    .describe(
      'Its role in the contract, as the contract names it, e.g. "Supplier", "Customer", "Licensor".',
    ),
});

export const ObligationsSchema = z.object({
  party: z.string().describe("The party's name, as in parties."),
  duties: z
    .array(z.string())
    .describe("What it must do, one short sentence each."),
});

export const ChangeSchema = z.object({
  kind: z
    .enum(["insertion", "deletion"])
    .describe(
      "insertion for text inside [+…+], deletion for text inside [-…-].",
    ),
  text: z
    .string()
    .describe(
      "The inserted or deleted text, exactly as written inside the mark.",
    ),
});

/**
 * A contract, every field but `changes` holding its value with the tracked changes
 * accepted. A record whose other fields still carry a change mark is refused, so the
 * model's reply is corrected or dropped, never stored.
 */
export const ContractSchema = z
  .object({
    title: z
      .string()
      .nullable()
      .describe(`The contract's title, ${ACCEPTED}; null when it has none.`),
    parties: z
      .array(PartySchema)
      .describe(`Every party to the contract with its role, ${ACCEPTED}.`),
    effectiveDate: date(`The date the contract takes effect, ${ACCEPTED}`),
    endDate: date(
      `The date the contract ends, ${ACCEPTED}`,
      "it runs until terminated or doesn't say",
    ),
    renewal: z
      .string()
      .nullable()
      .describe(
        `How the contract renews, in one sentence (e.g. "Renews for one-year terms unless either party gives 60 days' notice"), ${ACCEPTED}; null when it doesn't renew or doesn't say.`,
      ),
    obligations: z
      .array(ObligationsSchema)
      .describe(`What each party must do, ${ACCEPTED}.`),
    terminationNotice: z
      .string()
      .nullable()
      .describe(
        `The notice a party must give to end the contract (e.g. "30 days' written notice"), ${ACCEPTED}; null when it doesn't say.`,
      ),
    terminationCauses: z
      .array(z.string())
      .describe(
        `Each cause for which the contract may be ended, one short phrase each, ${ACCEPTED}.`,
      ),
    governingLaw: z
      .string()
      .nullable()
      .describe(
        `The state or country whose law governs the contract, ${ACCEPTED}; null when it doesn't say.`,
      ),
    changes: z
      .array(ChangeSchema)
      .describe(
        "Every tracked change in the document, in order: each [+…+] and each [-…-]; empty when it has none.",
      ),
  })
  .superRefine((contract, ctx) => {
    const { changes: _changes, ...fields } = contract;
    for (const [field, value] of Object.entries(fields)) {
      if (CHANGE_MARK.test(JSON.stringify(value))) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `${field} still carries a change mark: write it ${ACCEPTED}.`,
        });
      }
    }
  });

/** The schema for each kind of document, for `Output.object({ schema })`. */
export const documentSchemas = {
  invoice: InvoiceSchema,
  email: EmailSchema,
  letter: LetterSchema,
  job_posting: JobPostingSchema,
  contract: ContractSchema,
} as const satisfies Record<DocumentKind, z.ZodObject>;

export type Invoice = z.infer<typeof InvoiceSchema>;
export type Email = z.infer<typeof EmailSchema>;
export type Letter = z.infer<typeof LetterSchema>;
export type JobPosting = z.infer<typeof JobPostingSchema>;
export type Contract = z.infer<typeof ContractSchema>;
export type Change = z.infer<typeof ChangeSchema>;

/** The record a document of kind `K` becomes. */
export type DocumentOf<K extends DocumentKind> = z.infer<
  (typeof documentSchemas)[K]
>;
