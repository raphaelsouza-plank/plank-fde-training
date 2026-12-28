import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too (`pnpm chat`
// runs it with --conditions=react-server, under which `server-only` is an empty module).
import { query } from "./db.ts";
import { type Mcp } from "./mcp.ts";
import {
  fromIssue,
  fromLogin,
  IssueSchema,
  likeEscape,
  noNul,
  upsertContact,
  upsertTicket,
  type NewTicket,
  type Ticket,
} from "./unified.ts";

/**
 * The customer's tickets, as WorkBot keeps them: a copy of GitHub's issues (and
 * WorkBot's own requests, src/lib/requests.ts) in the `tickets` table, in the one shape
 * of src/lib/unified.ts, pulled by `pullTickets` and read by `findTickets`, so a search never
 * waits on GitHub and keeps answering when GitHub or the token fails. Writes go to
 * GitHub, each through `once`, so a key repeated by the model or the workflow engine
 * never writes twice.
 */

/** The repository the tickets live in. */
export type Repo = { owner: string; repo: string };

/** Issues a page of GitHub's list_issues brings, its maximum. */
const PER_PAGE = 100;

/** One page of GitHub's list_issues, as its MCP server answers it. */
const IssuePage = z.object({
  issues: z.array(IssueSchema),
  pageInfo: z.object({
    hasNextPage: z.boolean(),
    endCursor: z.string().nullish(),
  }),
});

/** Parses a tool's JSON answer with `schema`, failing loudly on any other shape. */
export function parseAnswer<T>(
  tool: string,
  text: string,
  schema: z.ZodType<T>,
): T {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(
      `${tool} answered with something that isn't JSON: ${text.slice(0, 200)}`,
    );
  }
  const result = schema.safeParse(json);
  if (!result.success) {
    throw new Error(
      `${tool} answered in an unexpected shape:\n${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}

/**
 * The repository's issues, a page at a time, oldest change first (or newest, with
 * `newestFirst`): all of them, or with
 * `since` only those updated at or after it (GitHub's `since` is inclusive, so the
 * newest issue of the last pull comes again). Closed issues come too.
 */
export async function* issuePages(
  mcp: Mcp,
  repo: Repo,
  { since, newestFirst = false }: { since?: Date; newestFirst?: boolean } = {},
): AsyncGenerator<NewTicket[]> {
  let after: string | undefined;
  for (;;) {
    const text = await mcp.call("list_issues", {
      owner: repo.owner,
      repo: repo.repo,
      orderBy: "UPDATED_AT",
      direction: newestFirst ? "DESC" : "ASC",
      perPage: PER_PAGE,
      ...(since ? { since: since.toISOString() } : {}),
      ...(after ? { after } : {}),
    });
    const page = parseAnswer("list_issues", text, IssuePage);
    yield page.issues.map((issue) => fromIssue(repo, issue));
    if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) return;
    after = page.pageInfo.endCursor;
  }
}

/**
 * Pulls what changed since the newest update the pulls have seen (everything on the
 * first pull, the backfill), upserts each issue over its row (the rules route one with
 * no team) and each assignee as a contact, and records the pull's time, count and that
 * newest update. The cursor is the pulls' own: file_ticket's copy of a new issue is
 * newer than issues changed since the last pull, and must not make the next one skip
 * them. Before a pull has recorded one, it is the newest GitHub row's.
 * Returns how many issues the pull brought. Nothing is deleted: an issue deleted in
 * GitHub stays in the copy.
 */
export async function pullTickets(mcp: Mcp, repo: Repo): Promise<number> {
  const [{ since }] = await query<{ since: Date | null }>(
    `SELECT COALESCE(
       (SELECT newest FROM syncs WHERE source = $1),
       (SELECT max(updated_at) FROM tickets WHERE source = 'github')
     ) AS since`,
    [syncKey(repo)],
  );
  let newest = since;
  let count = 0;
  const assignees = new Set<string>();
  for await (const page of issuePages(mcp, repo, {
    since: since ?? undefined,
  })) {
    for (const ticket of page) {
      await upsertTicket(ticket);
      if (ticket.assignee) assignees.add(ticket.assignee);
      if (!newest || ticket.updated_at > newest) newest = ticket.updated_at;
      count += 1;
    }
  }
  // Each login once, however many issues it is assigned.
  for (const login of assignees) await upsertContact(fromLogin(login));
  await query(
    `INSERT INTO syncs (source, pulled_at, count, newest) VALUES ($1, now(), $2, $3)
     ON CONFLICT (source) DO UPDATE SET pulled_at = excluded.pulled_at,
       count = excluded.count, newest = excluded.newest`,
    [syncKey(repo), count, newest],
  );
  return count;
}

const COLUMNS =
  "id, source, key, title, body, state, assignee, labels, link, team, priority, applied, updated_at";
/** The most tickets a list or a search returns. */
const TICKET_LIMIT = 200;
const FIND_LIMIT = 10;

/** What a repository's pulls are recorded under in `syncs`. */
function syncKey({ owner, repo }: Repo): string {
  return `${owner}/${repo}#`;
}

/** Every source's tickets, most recently updated first. */
export async function listTickets(): Promise<Ticket[]> {
  return query<Ticket>(
    `SELECT ${COLUMNS} FROM tickets ORDER BY updated_at DESC LIMIT ${TICKET_LIMIT}`,
  );
}

/**
 * The tickets, from every source, whose title or body holds every one of `words` (case
 * ignored), most recently updated first, at most FIND_LIMIT.
 */
export async function findTickets(words: string): Promise<Ticket[]> {
  const terms = noNul(words).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const conditions = terms.map(
    (_, i) => `(title || ' ' || body) ILIKE '%' || $${i + 1} || '%'`,
  );
  return query<Ticket>(
    `SELECT ${COLUMNS} FROM tickets
     WHERE ${conditions.join(" AND ")}
     ORDER BY updated_at DESC LIMIT ${FIND_LIMIT}`,
    terms.map(likeEscape),
  );
}

/**
 * The repository's last pull: when, and how many issues it brought; null before the
 * first.
 */
export async function lastSync(repo: Repo): Promise<{
  pulled_at: Date;
  count: number;
} | null> {
  const [row] = await query<{ pulled_at: Date; count: number }>(
    `SELECT pulled_at, count FROM syncs WHERE source = $1`,
    [syncKey(repo)],
  );
  return row ?? null;
}

/** What a write made in the ticketing system: the issue's number and the write's link. */
export type Written = { number: number; link: string };

/** How `once` ended: made now, found already made, or repeated from its record. */
export type Once = Written & { status: "made" | "found" | "repeated" };

/** A claim with no result after this long is a write that crashed. */
const STALE_CLAIM_MINUTES = 5;

/**
 * Runs `write` at most once per `kind` and `key`. It claims the key with an insert, so
 * of 2 calls at once only 1 writes, then records what the write made; the same key again
 * returns that record. When its own record can't be trusted, it looks in the ticketing
 * system first with `find` (by the write's signature line, from `since`, the first
 * claim's time) and writes only when nothing was made under the key: when a claim has
 * had no result for STALE_CLAIM_MINUTES (a crashed write), and when `write` throws
 * (it may have reached the system before it failed). A write that fails and left
 * nothing gives its key back. A claim younger than that is in flight, and throws.
 */
export async function once(
  kind: string,
  key: string,
  write: () => Promise<Written>,
  find: (since: Date) => Promise<Written | null>,
): Promise<Once> {
  // This call's token: the takeover and the release match it, so a slow writer whose
  // claim was taken over can't give back the claim of the caller who took it.
  const claim = crypto.randomUUID();
  const record = async (written: Written, status: Once["status"]) => {
    // The first result wins: a slow writer never overwrites the record of its taker.
    await query(
      `UPDATE filings SET number = $3, link = $4
       WHERE kind = $1 AND key = $2 AND link IS NULL`,
      [kind, key, written.number, written.link],
    );
    return { ...written, status };
  };

  const claimed = await claimKey(kind, key, claim);
  if ("status" in claimed) return claimed;
  const { since, taken } = claimed;
  /** What `find` turns up from the first claim, recorded; null when nothing was made. */
  const look = async () => {
    const found = await find(since);
    return found && record(found, "found");
  };
  // A claim taken over from a crashed write: look before writing.
  if (taken) {
    const found = await look();
    if (found) return found;
  }

  let made: Written;
  try {
    made = await write();
  } catch (error) {
    // The write may have reached the system before it failed: look before giving the
    // key back. If even the look fails, keep the claim, so a later call looks again.
    const found = await look();
    if (found) return found;
    await query(
      `DELETE FROM filings
       WHERE kind = $1 AND key = $2 AND link IS NULL AND claim = $3`,
      [kind, key, claim],
    );
    throw error;
  }
  return record(made, "made");
}

/**
 * Claims `key` for the caller holding `claim`, in one statement: a new row, or a claim
 * with no result for STALE_CLAIM_MINUTES taken over. It returns the time of the key's
 * first claim and whether this call took over; or the recorded result of a write
 * already made. Any other claim is in flight, and throws.
 */
async function claimKey(
  kind: string,
  key: string,
  claim: string,
): Promise<{ since: Date; taken: boolean } | Once> {
  const [claimed] = await query<{ created_at: Date; taken: boolean }>(
    `INSERT INTO filings (kind, key, claim) VALUES ($1, $2, $3)
     ON CONFLICT (kind, key) DO UPDATE SET claimed_at = now(), claim = excluded.claim
       WHERE filings.link IS NULL
         AND filings.claimed_at < now() - make_interval(mins => $4)
     RETURNING created_at, xmax <> 0 AS taken`,
    [kind, key, claim, STALE_CLAIM_MINUTES],
  );
  if (claimed) return { since: claimed.created_at, taken: claimed.taken };
  const [row] = await query<{ number: number | null; link: string | null }>(
    `SELECT number, link FROM filings WHERE kind = $1 AND key = $2`,
    [kind, key],
  );
  if (row?.link && row.number !== null) {
    return { number: row.number, link: row.link, status: "repeated" };
  }
  throw new Error(
    `A ${kind} under ${key} is in flight; try again in ${STALE_CLAIM_MINUTES} minutes.`,
  );
}
