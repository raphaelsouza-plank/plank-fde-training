import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too (`pnpm chat`
// runs it with --conditions=react-server, under which `server-only` is an empty module).
import { query } from "./db.ts";
import { type Mcp } from "./mcp.ts";

/**
 * The customer's tickets, as WorkBot keeps them: a copy of GitHub's issues in the
 * `tickets` table, pulled by `pullTickets` and read by `findTickets`, so a search never
 * waits on GitHub and keeps answering when GitHub or the token fails. Writes go to
 * GitHub, each through `once`, so a key repeated by the model or the workflow engine
 * never writes twice.
 */

/** The repository the tickets live in. */
export type Repo = { owner: string; repo: string };

/** A ticket in the one shape every source maps to. */
export type Ticket = {
  number: number;
  title: string;
  body: string;
  state: string;
  assignee: string | null;
  labels: string[];
  link: string;
  updated_at: Date;
};

const SOURCE = "github";
/** Issues a page of GitHub's list_issues brings, its maximum. */
const PER_PAGE = 100;

/**
 * One page of GitHub's list_issues, as its MCP server answers it (seen on the real
 * server: labels are names; no assignee has been seen yet, so either a login or an
 * object with one is taken).
 */
const IssuePage = z.object({
  issues: z.array(
    z.object({
      number: z.number().int().positive(),
      title: z.string(),
      body: z.string().nullish(),
      state: z.string(),
      updated_at: z.string(),
      labels: z.array(z.string()).nullish(),
      assignees: z
        .array(z.union([z.string(), z.object({ login: z.string() })]))
        .nullish(),
    }),
  ),
  pageInfo: z.object({
    hasNextPage: z.boolean(),
    endCursor: z.string().nullish(),
  }),
});

/** An assignee's login, whichever way GitHub sends it. */
function login(
  assignee: string | { login: string } | undefined,
): string | null {
  if (assignee === undefined) return null;
  return typeof assignee === "string" ? assignee : assignee.login;
}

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

/** The web address of an issue: GitHub's list_issues sends none. */
export function issueLink({ owner, repo }: Repo, number: number): string {
  return `https://github.com/${owner}/${repo}/issues/${number}`;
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
): AsyncGenerator<Ticket[]> {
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
    yield page.issues.map((issue) => ({
      number: issue.number,
      title: issue.title,
      body: issue.body ?? "",
      state: issue.state.toLowerCase(),
      assignee: login(issue.assignees?.[0]),
      labels: issue.labels ?? [],
      link: issueLink(repo, issue.number),
      updated_at: new Date(issue.updated_at),
    }));
    if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) return;
    after = page.pageInfo.endCursor;
  }
}

/**
 * Pulls what changed since the newest update already copied (everything on the first
 * pull, the backfill), upserts each issue over its row, and records the pull's time and
 * count. Returns how many issues the pull brought. Nothing is deleted: an issue deleted
 * in GitHub stays in the copy.
 */
export async function pullTickets(mcp: Mcp, repo: Repo): Promise<number> {
  const [{ since }] = await query<{ since: Date | null }>(
    `SELECT max(updated_at) AS since FROM tickets WHERE starts_with(id, $1)`,
    [prefix(repo)],
  );
  let count = 0;
  for await (const page of issuePages(mcp, repo, {
    since: since ?? undefined,
  })) {
    for (const ticket of page) {
      await query(
        `INSERT INTO tickets (id, source, number, title, body, state, assignee, labels, link, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb, $9, $10)
         ON CONFLICT (id) DO UPDATE SET
           title = excluded.title, body = excluded.body, state = excluded.state,
           assignee = excluded.assignee, labels = excluded.labels, link = excluded.link,
           updated_at = excluded.updated_at`,
        [
          `${prefix(repo)}${ticket.number}`,
          SOURCE,
          ticket.number,
          ticket.title,
          ticket.body,
          ticket.state,
          ticket.assignee,
          // Bound as text and cast, so neither driver encodes the JSON a second time.
          JSON.stringify(ticket.labels),
          ticket.link,
          ticket.updated_at,
        ],
      );
      count += 1;
    }
  }
  await query(
    `INSERT INTO syncs (source, pulled_at, count) VALUES ($1, now(), $2)
     ON CONFLICT (source) DO UPDATE SET pulled_at = excluded.pulled_at, count = excluded.count`,
    [SOURCE, count],
  );
  return count;
}

const COLUMNS =
  "number, title, body, state, assignee, labels, link, updated_at";
/** The most tickets a list or a search returns. */
const TICKET_LIMIT = 200;
const FIND_LIMIT = 10;

/** A ticket's id is this followed by its number, so a repository's rows share it. */
function prefix({ owner, repo }: Repo): string {
  return `${owner}/${repo}#`;
}

/** The repository's copy, most recently updated first. */
export async function listTickets(repo: Repo): Promise<Ticket[]> {
  return query<Ticket>(
    `SELECT ${COLUMNS} FROM tickets WHERE starts_with(id, $1)
     ORDER BY updated_at DESC LIMIT ${TICKET_LIMIT}`,
    [prefix(repo)],
  );
}

/**
 * The repository's tickets whose title or body holds every one of `words` (case
 * ignored), most recently updated first, at most FIND_LIMIT.
 */
export async function findTickets(
  repo: Repo,
  words: string,
): Promise<Ticket[]> {
  const terms = words.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const conditions = terms.map(
    (_, i) => `(title || ' ' || body) ILIKE '%' || $${i + 2} || '%'`,
  );
  return query<Ticket>(
    `SELECT ${COLUMNS} FROM tickets
     WHERE starts_with(id, $1) AND ${conditions.join(" AND ")}
     ORDER BY updated_at DESC LIMIT ${FIND_LIMIT}`,
    [
      prefix(repo),
      ...terms.map((term) => term.replace(/[\\%_]/g, (c) => `\\${c}`)),
    ],
  );
}

/** The copy's last pull: when, and how many issues it brought; null before the first. */
export async function lastSync(): Promise<{
  pulled_at: Date;
  count: number;
} | null> {
  const [row] = await query<{ pulled_at: Date; count: number }>(
    `SELECT pulled_at, count FROM syncs WHERE source = $1`,
    [SOURCE],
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
 * Claims `key` for the caller holding `claim`: the time of the key's first claim, and
 * whether this call took over a stale one; or the recorded result of a write already
 * made. A claim in flight throws. A row given back between the insert and the read is
 * claimed again, once.
 */
async function claimKey(
  kind: string,
  key: string,
  claim: string,
): Promise<{ since: Date; taken: boolean } | Once> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const [claimed] = await query<{ created_at: Date }>(
      `INSERT INTO filings (kind, key, claim) VALUES ($1, $2, $3)
       ON CONFLICT (kind, key) DO NOTHING RETURNING created_at`,
      [kind, key, claim],
    );
    if (claimed) return { since: claimed.created_at, taken: false };
    const [row] = await query<{ number: number | null; link: string | null }>(
      `SELECT number, link FROM filings WHERE kind = $1 AND key = $2`,
      [kind, key],
    );
    if (!row) continue;
    if (row.link && row.number !== null) {
      return { number: row.number, link: row.link, status: "repeated" };
    }
    const [taken] = await query<{ created_at: Date }>(
      `UPDATE filings SET claimed_at = now(), claim = $4
       WHERE kind = $1 AND key = $2 AND link IS NULL
         AND claimed_at < now() - make_interval(mins => $3)
       RETURNING created_at`,
      [kind, key, STALE_CLAIM_MINUTES, claim],
    );
    if (taken) return { since: taken.created_at, taken: true };
    break;
  }
  throw new Error(
    `A ${kind} under ${key} is in flight; try again in ${STALE_CLAIM_MINUTES} minutes.`,
  );
}
