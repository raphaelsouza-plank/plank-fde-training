import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too (`pnpm chat`
// runs it with --conditions=react-server, under which `server-only` is an empty module).
import { query } from "./db.ts";
import { type Mcp } from "./mcp.ts";
import {
  deleteTickets,
  fromIssue,
  fromLogin,
  IssueSchema,
  likeEscape,
  noNul,
  upsertContact,
  upsertTicket,
  type Issue,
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
 * newest issue of the last pull comes again), and with `state` only the open or the
 * closed ones. Without `state`, closed issues come too.
 */
export async function* issuePages(
  mcp: Mcp,
  repo: Repo,
  {
    since,
    state,
    newestFirst = false,
  }: { since?: Date; state?: IssueState; newestFirst?: boolean } = {},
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
      ...(state ? { state } : {}),
      ...(after ? { after } : {}),
    });
    const page = parseAnswer("list_issues", text, IssuePage);
    yield page.issues.map((issue) => fromIssue(repo, issue));
    if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) return;
    after = page.pageInfo.endCursor;
  }
}

/** The states GitHub's list_issues filters by. */
type IssueState = "OPEN" | "CLOSED";

/** What a full pull found: the issues it brought, and how the copy differed from them. */
export type Reconciled = {
  pulled: number;
  /** Issues the copy lacked, or held an older version of. */
  missed: number;
  /** Rows of the repository GitHub no longer has, now dropped from the copy. */
  gone: number;
};

/** How long the sync log keeps a row: the cards read only the last day. */
const LOG_KEEP_DAYS = 7;

/**
 * Pulls what changed since the newest update the pulls have seen (everything on the
 * first pull, the backfill), upserts each issue over its row (the rules route one with
 * no team) and each assignee as a contact, and records the pull's time, count and that
 * newest update. The cursor is the pulls' own: file_ticket's copy of a new issue is
 * newer than issues changed since the last pull, and must not make the next one skip
 * them. With none recorded yet, the pull brings everything again.
 * Each change the copy didn't already hold is logged with its lag; the backfill logs
 * none, since an issue's age there says nothing about how fresh the copy is, and a
 * change the webhook brought first isn't logged again.
 * Returns how many issues the pull brought.
 *
 * With `{ full: true }` it is the reconciliation: it pulls every issue, naming state
 * OPEN and then CLOSED, counts those the copy lacked or held older (`missed`), drops the
 * repository's rows GitHub no longer has (`gone`), and logs both, not as a pull.
 */
export async function pullTickets(mcp: Mcp, repo: Repo): Promise<number>;
export async function pullTickets(
  mcp: Mcp,
  repo: Repo,
  options: { full: true },
): Promise<Reconciled>;
export async function pullTickets(
  mcp: Mcp,
  repo: Repo,
  { full = false }: { full?: boolean } = {},
): Promise<number | Reconciled> {
  const since = (await lastSync(repo))?.newest ?? null;
  // The copy as the reconciliation found it: each GitHub row's id and update.
  const before = full ? await githubRows() : null;
  const passes: { since?: Date; state?: IssueState }[] = full
    ? [{ state: "OPEN" }, { state: "CLOSED" }]
    : [{ since: since ?? undefined }];
  let newest = since;
  let count = 0;
  let missed = 0;
  const seen = new Set<string>();
  const assignees = new Set<string>();
  for (const pass of passes) {
    for await (const page of issuePages(mcp, repo, pass)) {
      for (const ticket of page) {
        seen.add(ticket.id);
        if (ticket.assignee) assignees.add(ticket.assignee);
        // A version the copy already holds (the cursor's own issue again, or a change
        // the webhook brought first) is neither written nor logged a second time.
        const had = before ? before.get(ticket.id) : await storedAt(ticket.id);
        const changed = had === undefined || had < ticket.updated_at.getTime();
        if (changed && (await upsertTicket(ticket))) {
          if (before) missed += 1;
          else if (since) await logLag("pull", ticket.updated_at);
        }
        if (!newest || ticket.updated_at > newest) newest = ticket.updated_at;
        count += 1;
      }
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
  if (!before) return count;

  const gone = [...before.keys()].filter((id) => !seen.has(id));
  await deleteTickets(gone);
  await query(
    `INSERT INTO sync_log (kind, missed, gone) VALUES ('reconcile', $1, $2)`,
    [missed, gone.length],
  );
  await query(
    `DELETE FROM sync_log WHERE time <= now() - make_interval(days => ${LOG_KEEP_DAYS})`,
  );
  return { pulled: count, missed, gone: gone.length };
}

/** The `updated_at`, in ms, of the copy's row with this id; undefined with none. */
async function storedAt(id: string): Promise<number | undefined> {
  const [row] = await query<{ updated_at: Date }>(
    `SELECT updated_at FROM tickets WHERE id = $1`,
    [id],
  );
  return row?.updated_at.getTime();
}

/** Every GitHub ticket in the copy, by id, with its update in ms. */
async function githubRows(): Promise<Map<string, number>> {
  const rows = await query<{ id: string; updated_at: Date }>(
    `SELECT id, updated_at FROM tickets WHERE source = 'github'`,
  );
  return new Map(rows.map((row) => [row.id, row.updated_at.getTime()]));
}

/**
 * Logs a change to the copy with its lag: whole seconds from the issue's `updated_at`
 * to now on the database's clock, 0 when that clock is behind GitHub's.
 */
async function logLag(kind: "webhook" | "pull", updatedAt: Date) {
  await query(
    `INSERT INTO sync_log (kind, lag_s)
     VALUES ($1, GREATEST(0, floor(extract(epoch FROM now() - $2::timestamptz)))::integer)`,
    [kind, updatedAt],
  );
}

/**
 * Applies one change GitHub's webhook sent about issue `issue` of `repo`: `deleted`
 * drops its row, any other action replaces it (an older version is dropped, as in a
 * pull, and so is a redelivery of the version held) and keeps its assignee as a contact.
 * A replacement is logged with its lag.
 */
export async function applyIssueChange(
  repo: Repo,
  action: string,
  issue: Issue,
): Promise<void> {
  const ticket = fromIssue(repo, issue);
  if (action === "deleted") {
    await deleteTickets([ticket.id]);
    return;
  }
  // A redelivery of a version the copy holds, or an older one, changes nothing.
  const had = await storedAt(ticket.id);
  if (had !== undefined && had >= ticket.updated_at.getTime()) return;
  if (!(await upsertTicket(ticket))) return;
  if (ticket.assignee) await upsertContact(fromLogin(ticket.assignee));
  await logLag("webhook", ticket.updated_at);
}

const SyncSummarySchema = z.object({
  size: z.coerce.number(),
  webhook_lag_s: z.coerce.number().nullable(),
  pull_lag_s: z.coerce.number().nullable(),
  reconciled_at: z.coerce.date().nullable(),
  missed: z.coerce.number().nullable(),
  gone: z.coerce.number().nullable(),
});

/**
 * How fresh the copy is: how many tickets it holds, the median lag in seconds of the
 * last day's webhook and pull changes (null with none), and the last day's latest
 * reconciliation (nulls with none).
 */
export type SyncSummary = z.infer<typeof SyncSummarySchema>;

export async function syncSummary(): Promise<SyncSummary> {
  const day = `time > now() - make_interval(hours => 24)`;
  const median = (kind: string) =>
    `(SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY lag_s)
      FROM sync_log WHERE kind = '${kind}' AND ${day})`;
  const [row] = await query(
    `SELECT (SELECT count(*) FROM tickets) AS size,
       ${median("webhook")} AS webhook_lag_s,
       ${median("pull")} AS pull_lag_s,
       last.time AS reconciled_at, last.missed, last.gone
     FROM (SELECT 1) AS one
     LEFT JOIN (SELECT time, missed, gone FROM sync_log
                WHERE kind = 'reconcile' AND ${day}
                ORDER BY time DESC LIMIT 1) AS last ON true`,
  );
  return SyncSummarySchema.parse(row);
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
 * The repository's last pull: when, how many issues it brought and the newest update
 * the pulls have seen (where the next one starts); null before the first.
 */
export async function lastSync(repo: Repo): Promise<{
  pulled_at: Date;
  count: number;
  newest: Date | null;
} | null> {
  const [row] = await query<{
    pulled_at: Date;
    count: number;
    newest: Date | null;
  }>(`SELECT pulled_at, count, newest FROM syncs WHERE source = $1`, [
    syncKey(repo),
  ]);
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
