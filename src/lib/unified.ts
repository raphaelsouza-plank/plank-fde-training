import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too (`pnpm chat`
// runs it with --conditions=react-server, under which `server-only` is an empty module).
import { query } from "./db.ts";
import type { DocumentRecord } from "./documents.ts";
import type { Priority, Team, WorkRequest } from "./request-model.ts";
import { applyRules, normalizePhone, type Applied } from "./rules.ts";

/**
 * One shape for every source: a GitHub issue and a WorkBot request become a `Ticket`, a
 * GitHub login and the person a document names become a `Contact`. Each source has its
 * `from…` mapper, and `upsertTicket` and `upsertContact` run the rules
 * (`src/lib/rules.ts`) before storing a row, with the changes they made in `applied`.
 * An id is `source#key` (`github#164`, `workbot#<uuid>`, `document#jane@acme.com`), so
 * records from two sources never merge.
 */

/** Where a ticket comes from. */
type TicketSource = "github" | "workbot";

/** A ticket, from any source, as the `tickets` table keeps it. */
export type Ticket = {
  id: string;
  source: TicketSource;
  /** The source's own key: an issue's number, a request's uuid. */
  key: string;
  title: string;
  body: string;
  state: string;
  assignee: string | null;
  labels: string[];
  link: string;
  team: Team | null;
  priority: Priority | null;
  /** What the rules changed when the row was stored, each with its rule. */
  applied: Applied[];
  updated_at: Date;
};

/** A ticket as a mapper makes it, before the rules run. */
export type NewTicket = Omit<Ticket, "applied">;

/** Where a contact comes from: a GitHub login, or the person a document names. */
type ContactSource = "github" | "document";

export type Contact = {
  id: string;
  source: ContactSource;
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  applied: Applied[];
};

type NewContact = Omit<Contact, "applied">;

/** The id of a record of `source`, by its key there. */
function idOf(source: string, key: string): string {
  return `${source}#${key}`;
}

/**
 * A GitHub issue, in either shape GitHub sends: list_issues (labels as names) or
 * issue_read's get (labels as objects with a name, assignees as objects with a login).
 * An empty labels or assignees list may be left out.
 */
export const IssueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  updated_at: z.string(),
  labels: z
    .array(z.union([z.string(), z.object({ name: z.string() })]))
    .nullish(),
  assignees: z
    .array(z.union([z.string(), z.object({ login: z.string() })]))
    .nullish(),
});
export type Issue = z.infer<typeof IssueSchema>;

/** The web address of issue `number` in `owner/repo`. */
export function issueLink(
  { owner, repo }: { owner: string; repo: string },
  number: number,
): string {
  return `https://github.com/${owner}/${repo}/issues/${number}`;
}

/** Text without NUL bytes, which a Postgres text column refuses. */
export function noNul(text: string): string {
  return text.replaceAll("\u0000", "");
}

/** Text for an ILIKE pattern, its wildcards and escape character matched as themselves. */
export function likeEscape(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** A GitHub issue as a ticket, with no team yet: the rules route it. */
export function fromIssue(
  repo: { owner: string; repo: string },
  issue: Issue,
): NewTicket {
  const assignee = issue.assignees?.[0];
  return {
    id: idOf("github", String(issue.number)),
    source: "github",
    key: String(issue.number),
    title: noNul(issue.title),
    body: noNul(issue.body ?? ""),
    state: issue.state.toLowerCase(),
    assignee:
      typeof assignee === "object" ? assignee.login : (assignee ?? null),
    labels: (issue.labels ?? []).map((label) =>
      typeof label === "string" ? label : label.name,
    ),
    link: issueLink(repo, issue.number),
    team: null,
    priority: null,
    updated_at: new Date(issue.updated_at),
  };
}

/**
 * A WorkBot request as a ticket. Its team is already set, so no routing rule changes it;
 * `updatedAt` is when it last changed (its creation, unless given).
 */
export function fromRequest(
  request: WorkRequest,
  updatedAt: Date = request.createdAt,
): NewTicket {
  return {
    id: idOf("workbot", request.id),
    source: "workbot",
    key: request.id,
    title: request.title,
    body: request.details,
    state: request.status,
    assignee: null,
    labels: [],
    link: `/requests/${request.id}`,
    team: request.team,
    priority: request.priority,
    updated_at: updatedAt,
  };
}

/** A GitHub login as a contact: all GitHub tells of a person is the login. */
export function fromLogin(login: string): NewContact {
  return {
    id: idOf("github", login),
    source: "github",
    name: login,
    email: null,
    phone: null,
    company: null,
  };
}

const EMAIL = /[^\s<>()@,;"]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;

/** A document's contact, keyed by its lower-cased email; null without an email. */
function documentContact(
  name: string | null,
  email: string | null,
  phone: string | null = null,
): NewContact | null {
  const address = addressIn(email ?? "")?.toLowerCase();
  if (!address) return null;
  return {
    id: idOf("document", address),
    source: "document",
    name: name?.trim() || null,
    email: address,
    phone: phone?.trim() || null,
    company: null,
  };
}

/** The part of `"Jane Roe" <jane@acme.com>` in angle brackets, when there is one. */
const ANGLED = /<([^<>]*)>/;

/**
 * The address a From text names: the one in angle brackets when there is one, since
 * the display name before it is free text and may itself look like an address
 * (`"ceo@acme.com" <someone@else.com>`); otherwise the first address in it.
 */
function addressIn(text: string): string | undefined {
  return (ANGLED.exec(text)?.[1] ?? text).match(EMAIL)?.[0];
}

/** The name in a From text: what's left without its address, quotes and brackets. */
function nameIn(text: string): string | null {
  const name = (
    ANGLED.test(text) ? text.replace(ANGLED, "") : text.replace(EMAIL, "")
  )
    .replace(/[<>()"]/g, "")
    .trim();
  return name || null;
}

/**
 * The person a document names, as a contact: an invoice's vendor, an email's sender, a
 * letter's writer. A job posting or a contract names no one person to contact (a contract's
 * parties are organizations), and a person with no email
 * can't be keyed, so both map to null.
 */
export function fromDocument(document: DocumentRecord): NewContact | null {
  switch (document.type) {
    case "invoice": {
      const { vendor, vendorEmail, vendorPhone } = document.data;
      return documentContact(vendor, vendorEmail, vendorPhone);
    }
    case "email":
      return documentContact(nameIn(document.data.from), document.data.from);
    case "letter": {
      const from = document.data.from;
      return from ? documentContact(nameIn(from), from) : null;
    }
    case "job_posting":
    case "contract":
      return null;
  }
}

/**
 * Stores a ticket after the routing rules run on it (a ticket with no team gets the one
 * its title points to), with their changes in `applied`. A version no newer than the
 * row's `updated_at` (an older one, or the one it holds, sent again) is dropped. True
 * when the row was written: the copy didn't hold this version.
 */
export async function upsertTicket(ticket: NewTicket): Promise<boolean> {
  const { record: routed, applied } = applyRules("ticket", ticket);
  const rows = await query(
    `INSERT INTO tickets (id, source, key, title, body, state, assignee, labels, link,
                          team, priority, applied, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb, $9, $10, $11, $12::text::jsonb, $13)
     ON CONFLICT (tenant, id) DO UPDATE SET
       title = excluded.title, body = excluded.body, state = excluded.state,
       assignee = excluded.assignee, labels = excluded.labels, link = excluded.link,
       team = excluded.team, priority = excluded.priority, applied = excluded.applied,
       updated_at = excluded.updated_at
     WHERE tickets.updated_at < excluded.updated_at
     RETURNING id`,
    [
      routed.id,
      routed.source,
      routed.key,
      routed.title,
      routed.body,
      routed.state,
      routed.assignee,
      // Bound as text and cast, so neither driver encodes the JSON a second time.
      JSON.stringify(routed.labels),
      routed.link,
      routed.team,
      routed.priority,
      JSON.stringify(applied),
      routed.updated_at,
    ],
  );
  return rows.length > 0;
}

/** Deletes the tickets with these ids, in one statement; an id with no row is ignored. */
export async function deleteTickets(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await query(`DELETE FROM tickets WHERE id = ANY($1::text[])`, [ids]);
}

/**
 * Stores a contact after the contact rules run on it (the phone in E.164, the company
 * from the email's domain). A contact already stored keeps every field it has: a later
 * sighting fills only the fields it lacks, and adds to `applied` only the changes it
 * kept.
 */
export async function upsertContact(contact: NewContact): Promise<void> {
  const { record: tidied, applied } = applyRules("contact", contact);
  await query(
    `INSERT INTO contacts (id, source, name, email, phone, company, applied)
     VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb)
     ON CONFLICT (tenant, id) DO UPDATE SET
       name = COALESCE(contacts.name, excluded.name),
       email = COALESCE(contacts.email, excluded.email),
       phone = COALESCE(contacts.phone, excluded.phone),
       company = COALESCE(contacts.company, excluded.company),
       applied = contacts.applied || COALESCE((
         SELECT jsonb_agg(change) FROM jsonb_array_elements(excluded.applied) AS change
         WHERE CASE change->>'field'
           WHEN 'name' THEN contacts.name WHEN 'email' THEN contacts.email
           WHEN 'phone' THEN contacts.phone WHEN 'company' THEN contacts.company
         END IS NULL
       ), '[]'::jsonb)`,
    [
      tidied.id,
      tidied.source,
      tidied.name,
      tidied.email,
      tidied.phone,
      tidied.company,
      JSON.stringify(applied),
    ],
  );
}

/** The most contacts a search returns. */
const CONTACT_LIMIT = 10;

/**
 * The contacts a search finds: by phone when `text` reads as one (in E.164, so
 * "(555) 123-4567" finds +15551234567), otherwise those whose name, email or company
 * holds it, case ignored. At most CONTACT_LIMIT, by id.
 */
export async function findContacts(text: string): Promise<Contact[]> {
  const words = noNul(text).trim();
  if (!words) return [];
  const phone = normalizePhone(words);
  return query<Contact>(
    `SELECT id, source, name, email, phone, company, applied FROM contacts
     WHERE ${phone ? "phone = $1" : "concat_ws(' ', name, email, company) ILIKE '%' || $1 || '%'"}
     ORDER BY id LIMIT ${CONTACT_LIMIT}`,
    [phone ?? likeEscape(words)],
  );
}

/**
 * A ticket's team and the rule that set it, "team finance, set by rule route-finance";
 * just "team finance" for one that came with its team, or "no team".
 */
export function teamLabel(ticket: Pick<Ticket, "team" | "applied">): string {
  if (!ticket.team) return "no team";
  const rule = ticket.applied.find((change) => change.field === "team")?.rule;
  return `team ${ticket.team}${rule ? `, set by rule ${rule}` : ""}`;
}
