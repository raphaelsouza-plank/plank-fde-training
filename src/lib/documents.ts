import "server-only";

import { type LanguageModel } from "ai";
import { z } from "zod";

import { customer } from "@/lib/customer";
import { query, type Row } from "@/lib/db";
import {
  DOCUMENT_KINDS,
  documentSchemas,
  type Contract,
  type DocumentKind,
  type Email,
  type Invoice,
  type JobPosting,
  type Letter,
} from "@/lib/document-model";
import {
  classify,
  extract,
  READ_PATHS,
  route,
  type Source,
} from "@/lib/extract";
import {
  DETAILS_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  type RequestDraft,
  type Priority,
  type WorkRequest,
} from "@/lib/request-model";
import { createRequest, NewRequestSchema } from "@/lib/requests";
import { applyRules } from "@/lib/rules";
import { fromDocument, upsertContact } from "@/lib/unified";

/**
 * Documents as requests: a document is classified, extracted with its kind's schema
 * (src/lib/extract.ts), turned into a request by `toRequest`, and its record kept in the
 * `documents` table (see `src/lib/schema.ts`) next to the request, never the file itself.
 */

export { classify };

/** A record with its kind, so each branch of toRequest sees its own record's type. */
export type DocumentRecord =
  | { type: "invoice"; data: Invoice }
  | { type: "email"; data: Email }
  | { type: "letter"; data: Letter }
  | { type: "job_posting"; data: JobPosting }
  | { type: "contract"; data: Contract };

/** An amount as an invoice writes it: 1551.35 becomes "1,551.35". */
function money(amount: number): string {
  return amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Lines of details, blank ones dropped. */
function lines(...parts: (string | null | undefined | false)[]): string {
  return parts.filter((part) => part).join("\n");
}

/** A list as "- item" lines, or nothing when it is empty. */
function bullets(heading: string, items: string[]): string | null {
  return items.length === 0
    ? null
    : `${heading}\n${items.map((item) => `- ${item}`).join("\n")}`;
}

/** Text cut to `max` characters, with an ellipsis when it was longer. */
function fit(text: string, max: number): string {
  const trimmed = text.trim().replace(/\s+/g, " ");
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** The text, or null when it is null or only whitespace, so `??` falls back. */
function present(text: string | null): string | null {
  return text?.trim() ? text : null;
}

function invoiceRequest(invoice: Invoice): RequestDraft {
  const amount =
    invoice.total === null
      ? null
      : `${invoice.currency ? `${invoice.currency} ` : ""}${money(invoice.total)}`;
  const title = [
    `Pay ${invoice.vendor} invoice`,
    invoice.number ? ` ${invoice.number}` : "",
    amount ? `, ${amount}` : "",
  ].join("");
  return {
    title,
    details: lines(
      invoice.dueDate && `Due ${invoice.dueDate}.`,
      invoice.issueDate && `Issued ${invoice.issueDate}.`,
      invoice.terms && `Terms: ${invoice.terms}`,
      bullets(
        "Lines:",
        invoice.lines.map(
          (line) =>
            `${line.description}${line.amount === null ? "" : `: ${money(line.amount)}`}`,
        ),
      ),
    ),
    team: customer.filing.invoice,
    priority: "medium",
  };
}

function emailRequest(email: Email): RequestDraft {
  const subject =
    present(email.subject) ?? email.actions[0] ?? `Email from ${email.from}`;
  const kind = {
    complaint: "Complaint",
    question: "Question",
    request: "Request",
    update: "Update",
  }[email.intent];
  return {
    title: `${kind}: ${subject}`,
    details: lines(`From ${email.from}.`, bullets("Asked for:", email.actions)),
    team:
      email.intent === "complaint" || email.intent === "question"
        ? customer.filing[email.intent]
        : customer.filing.email,
    priority: email.urgency satisfies Priority,
  };
}

function letterRequest(letter: Letter): RequestDraft {
  return {
    title:
      present(letter.subject) ??
      `Letter from ${letter.from ?? "an unknown sender"}`,
    details: lines(
      letter.from &&
        `From ${letter.from}${letter.date ? `, ${letter.date}` : ""}.`,
      letter.summary,
      bullets("Asked for:", letter.requested),
      bullets(
        "Fields:",
        letter.fields.map(
          (field) => `${field.label}: ${field.value ?? "(blank)"}`,
        ),
      ),
    ),
    team: customer.filing.letter,
    priority: "medium",
  };
}

function postingRequest(posting: JobPosting): RequestDraft {
  const where = [posting.company, posting.location].filter(Boolean).join(", ");
  const pay = posting.salary
    ? [
        posting.salary.currency,
        posting.salary.min === null ? null : money(posting.salary.min),
        posting.salary.max !== null && posting.salary.max !== posting.salary.min
          ? `to ${money(posting.salary.max)}`
          : null,
        posting.salary.period && `a ${posting.salary.period}`,
      ]
        .filter(Boolean)
        .join(" ")
    : null;
  return {
    title: `Job posting: ${posting.title}${where ? ` (${where})` : ""}`,
    details: lines(
      posting.workplace && `Workplace: ${posting.workplace}.`,
      pay && `Pay: ${pay}.`,
      bullets("Responsibilities:", posting.responsibilities),
      bullets("Requirements:", posting.requirements),
    ),
    team: customer.filing.job_posting,
    priority: "medium",
  };
}

function contractRequest(contract: Contract): RequestDraft {
  const parties = contract.parties.map(
    (party) => `${party.name} (${party.role})`,
  );
  return {
    title: `Contract: ${present(contract.title) ?? "untitled"}${
      parties.length > 0
        ? ` with ${contract.parties.map((party) => party.name).join(", ")}`
        : ""
    }`,
    details: lines(
      parties.length > 0 && `Parties: ${parties.join(", ")}.`,
      contract.effectiveDate &&
        `In effect from ${contract.effectiveDate}${contract.endDate ? ` to ${contract.endDate}` : ""}.`,
      contract.renewal && `Renewal: ${contract.renewal}`,
      contract.terminationNotice &&
        `Termination notice: ${contract.terminationNotice}`,
      contract.governingLaw && `Governing law: ${contract.governingLaw}.`,
      contract.changes.length > 0 &&
        `Tracked changes: ${contract.changes.length}, shown on the request's document.`,
    ),
    team: customer.filing.contract,
    priority: "medium",
  };
}

/**
 * The request a document becomes, filed to the team the customer's `filing` names for
 * its kind: an invoice, titled "Pay <vendor> invoice <number>, <currency> <total>"; an
 * email by its intent (a complaint or a question) or else as an email, with its urgency
 * as the priority; a letter or a form; a job posting; a contract, titled "Contract:
 * <title> with <parties>", with its tracked changes counted. The title is cut to 120 characters
 * and the details to 2,000, and NewRequestSchema checks the rest.
 */
export function toRequest(document: DocumentRecord): RequestDraft {
  let request: RequestDraft;
  switch (document.type) {
    case "invoice":
      request = invoiceRequest(document.data);
      break;
    case "email":
      request = emailRequest(document.data);
      break;
    case "letter":
      request = letterRequest(document.data);
      break;
    case "job_posting":
      request = postingRequest(document.data);
      break;
    case "contract":
      request = contractRequest(document.data);
      break;
  }
  return NewRequestSchema.parse({
    ...request,
    title: fit(request.title, TITLE_MAX_LENGTH),
    details:
      request.details.length > DETAILS_MAX_LENGTH
        ? `${request.details.slice(0, DETAILS_MAX_LENGTH - 1)}…`
        : request.details,
  });
}

export const StoredDocumentSchema = z.object({
  id: z.uuid(),
  requestId: z.uuid(),
  type: z.enum(DOCUMENT_KINDS),
  name: z.string(),
  data: z.record(z.string(), z.unknown()),
  confidence: z.record(z.string(), z.number()),
  review: z.array(z.string()),
  /** How the model read it (route): null for a document stored before paths. */
  path: z.enum(READ_PATHS).nullable(),
  createdAt: z.coerce.date(),
});
export type StoredDocument = z.infer<typeof StoredDocumentSchema>;

export type NewDocument = Omit<StoredDocument, "id" | "createdAt">;

const COLUMNS = `id, request_id AS "requestId", type, name, data, confidence, review, path, created_at AS "createdAt"`;

/** The longest name kept for a document. */
export const NAME_MAX_LENGTH = 200;

/**
 * A document's record and review list after its kind's rules: an invoice the rules flag
 * (one over 5,000, for the finance lead) gets `flags`, and "flags" joins the fields a
 * person must review. Other kinds are returned as they are.
 */
export function withRules(
  type: DocumentKind,
  data: Record<string, unknown>,
  review: string[],
): { data: Record<string, unknown>; review: string[] } {
  if (type !== "invoice") return { data, review };
  const { record, applied } = applyRules("invoice", data);
  const flagged = applied.some((change) => change.field === "flags");
  return {
    data: record,
    review:
      flagged && !review.includes("flags") ? [...review, "flags"] : review,
  };
}

/**
 * Stores a document's record for a request and returns it, after its kind's rules
 * (`withRules`). `keepContact` then keeps the person it names. The record, the confidence
 * and the review list are bound as the values themselves: postgres.js and PGlite both
 * serialize a value bound to a jsonb column, so a JSON string would be encoded twice.
 */
export async function saveDocument(
  document: NewDocument,
): Promise<StoredDocument> {
  const { data, review } = withRules(
    document.type,
    document.data,
    document.review,
  );
  const rows = await query(
    `INSERT INTO documents (id, request_id, type, name, data, confidence, review, path)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${COLUMNS}`,
    [
      crypto.randomUUID(),
      document.requestId,
      document.type,
      fit(document.name, NAME_MAX_LENGTH) || "Document",
      data,
      document.confidence,
      review,
      document.path,
    ],
  );
  return StoredDocumentSchema.parse(rows[0]);
}

/**
 * Keeps the person a stored document names as a contact (`fromDocument`), if it names
 * one with an email. A write of its own, after the document's, so a failed save leaves
 * no contact and a retried contact never saves the document twice.
 */
export async function keepContact(
  document: Pick<StoredDocument, "type" | "data">,
): Promise<void> {
  const contact = contactOf(document);
  if (contact) await upsertContact(contact);
}

/** The person a stored document names, as a contact (`fromDocument`), or null. */
function contactOf(document: Pick<StoredDocument, "type" | "data">) {
  return fromDocument({
    type: document.type,
    data: document.data,
  } as DocumentRecord);
}

/**
 * Checks every stored document's contact against the contacts and stores those never
 * written (`fromDocument`, then `upsertContact`), so a contact whose write failed after
 * its document's still arrives; a contact already there is left as it is. A row that
 * doesn't read as a document is skipped and logged. Returns how many it stored.
 */
export async function syncContacts(): Promise<number> {
  const rows = await query(
    `SELECT ${COLUMNS} FROM documents ORDER BY created_at, seq`,
  );
  // Each contact once, however many documents name it.
  const contacts = [
    ...new Map(
      toDocuments("syncContacts", rows).flatMap((document) => {
        const contact = contactOf(document);
        return contact ? [[contact.id, contact] as const] : [];
      }),
    ).values(),
  ];
  const held = new Set(
    (
      await query<{ id: string }>(
        `SELECT id FROM contacts WHERE id = ANY($1::text[])`,
        [contacts.map((contact) => contact.id)],
      )
    ).map((row) => row.id),
  );
  const missing = contacts.filter((contact) => !held.has(contact.id));
  for (const contact of missing) await upsertContact(contact);
  return missing.length;
}

/**
 * A request's documents, oldest first. An id that isn't a uuid has none, and a row that
 * doesn't read as a document is left out (and logged), so it can't break the page.
 */
export async function listDocuments(
  requestId: string,
): Promise<StoredDocument[]> {
  if (!z.uuid().safeParse(requestId).success) return [];
  const rows = await query(
    `SELECT ${COLUMNS} FROM documents
     WHERE request_id = $1
     ORDER BY created_at, seq`,
    [requestId],
  );
  return toDocuments("listDocuments", rows);
}

/** The rows that read as documents; any other is left out, and logged under `caller`. */
function toDocuments(caller: string, rows: Row[]): StoredDocument[] {
  return rows.flatMap((row) => {
    const parsed = StoredDocumentSchema.safeParse(row);
    if (parsed.success) return [parsed.data];
    console.error(
      `${caller}: skipped a row that isn't a document: ${parsed.error.message}`,
    );
    return [];
  });
}

/** Model calls one ingest makes: classify, then extract (more if it needs corrections). */
export const INGEST_CALLS = 2;

/**
 * A document in, a request out: routes the source once (route: a PDF as its pages' text
 * or as the file), classifies it, extracts it with its kind's schema, files the request
 * toRequest makes and saves the record under `name`, with the path it was read by. Throws ExtractError when the model can't give a kind or a record, and
 * ReadPageError for a page that can't be read; nothing is stored then.
 */
export async function ingest(
  source: Source,
  name: string,
  model: LanguageModel,
): Promise<{ request: WorkRequest; document: StoredDocument }> {
  const { path, parts } = await route(source);
  const type: DocumentKind = await classify(parts, model);
  const result = await extract(parts, documentSchemas[type], model);
  const record = { type, data: result.data } as DocumentRecord;
  const request = await createRequest(toRequest(record));
  const document = await saveDocument({
    requestId: request.id,
    type,
    name,
    data: result.data as Record<string, unknown>,
    confidence: result.confidence,
    review: result.review,
    path,
  });
  await keepContact(document);
  return { request, document };
}
