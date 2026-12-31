import { EMBEDDING_DIMENSIONS } from "./embeddings.ts";
import { ENTITY_TABLES } from "./generated/tables.ts";

/**
 * The statements written by hand: statements `src/lib/db.ts` runs, in order, every time it opens
 * the database. Each one must be idempotent, safe to run again on a database that
 * already has it (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`,
 * `ALTER TABLE … ADD COLUMN IF NOT EXISTS`). To change the schema, append a statement;
 * never edit or remove one that has already run against a real database.
 */
export const BASE_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS requests (
    id uuid PRIMARY KEY,
    title text NOT NULL,
    details text NOT NULL DEFAULT '',
    team text NOT NULL,
    priority text NOT NULL,
    status text NOT NULL DEFAULT 'open',
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS requests_created_at_idx ON requests (created_at DESC)`,
  // Insertion order, to break ties between requests created in the same instant.
  `ALTER TABLE requests ADD COLUMN IF NOT EXISTS seq bigint GENERATED ALWAYS AS IDENTITY`,
  // Notes the save_note tool keeps for the person chatting with WorkBot.
  `CREATE TABLE IF NOT EXISTS notes (
    id uuid PRIMARY KEY,
    title text NOT NULL,
    content text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    seq bigint GENERATED ALWAYS AS IDENTITY
  )`,
  // Whose note it is: the id of the person the tool loop runs for.
  `ALTER TABLE notes ADD COLUMN IF NOT EXISTS owner text NOT NULL DEFAULT ''`,
  `CREATE INDEX IF NOT EXISTS notes_owner_created_at_idx ON notes (owner, created_at DESC)`,
  // One row per served /api/chat request, by client IP, for the hourly limit; rows past
  // the hour are deleted now and then, for every IP (src/lib/chat-access.ts).
  `CREATE TABLE IF NOT EXISTS chat_requests (
    ip text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS chat_requests_ip_created_at_idx ON chat_requests (ip, created_at)`,
  // For the purge of expired rows across all IPs.
  `CREATE INDEX IF NOT EXISTS chat_requests_created_at_idx ON chat_requests (created_at)`,
  // Facts the web chat keeps about a visitor (src/lib/memory.ts): one sentence each, and
  // the same sentence twice is one memory, whatever its kind.
  `CREATE TABLE IF NOT EXISTS memories (
    visitor text NOT NULL,
    kind text NOT NULL,
    text text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (visitor, text)
  )`,
  // An id per memory, for the Settings page's Forget buttons.
  `ALTER TABLE memories ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid()`,
  `CREATE UNIQUE INDEX IF NOT EXISTS memories_id_idx ON memories (id)`,
  // Insertion order, to break ties between memories kept in the same instant.
  `ALTER TABLE memories ADD COLUMN IF NOT EXISTS seq bigint GENERATED ALWAYS AS IDENTITY`,
  // Each chat's memory note, as rendered on its first message: every later turn sends the
  // same words, so a chat keeps one set of instructions and its prompt cache.
  `CREATE TABLE IF NOT EXISTS chat_notes (
    visitor text NOT NULL,
    chat text NOT NULL,
    note text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (visitor, chat)
  )`,
  // When a chat's note was last used, for pruning notes of chats left untouched.
  `ALTER TABLE chat_notes ADD COLUMN IF NOT EXISTS used_at timestamptz NOT NULL DEFAULT now()`,
  `CREATE INDEX IF NOT EXISTS chat_notes_used_at_idx ON chat_notes (used_at)`,
  // Each chat's conversation as the server keeps it (src/lib/history.ts): whose it is
  // (person, the chat's memory owner) and its UI messages, each marked with the channel
  // it came by, kept for retention.conversations days after its last message.
  `CREATE TABLE IF NOT EXISTS conversations (
    id text NOT NULL,
    person text NOT NULL,
    messages jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id)
  )`,
  `CREATE INDEX IF NOT EXISTS conversations_updated_at_idx ON conversations (updated_at)`,
  // Each sender on a channel other than the web (src/lib/channels.ts): the person behind
  // it (its own, <channel>:<address>, until it links), the conversation it continues,
  // when it last wrote and whether it opted out; kept retention.conversations days after
  // its last write.
  `CREATE TABLE IF NOT EXISTS channels (
    channel text NOT NULL,
    address text NOT NULL,
    person text NOT NULL,
    conversation text NOT NULL,
    last_seen timestamptz NOT NULL DEFAULT now(),
    opted_out boolean NOT NULL DEFAULT false,
    PRIMARY KEY (channel, address)
  )`,
  `CREATE INDEX IF NOT EXISTS channels_last_seen_idx ON channels (last_seen)`,
  // The codes that link a sender to a person and a conversation: only each code's
  // SHA-256, deleted when it links or once it has expired.
  `CREATE TABLE IF NOT EXISTS link_codes (
    hash text NOT NULL,
    person text NOT NULL,
    conversation text NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (hash)
  )`,
  // Each reply WorkBot sends by SMS or WhatsApp (src/lib/outbound.ts), keyed by Twilio's
  // id of the message it answers, so a run that repeats queues it once: where it stands
  // (queued, sent, retrying, failed), Twilio's id once it accepted it, Twilio's latest
  // status, the error that stopped or delayed it, and whether it went as the approved
  // template; kept retention.conversations days after it was queued.
  `CREATE TABLE IF NOT EXISTS outbound (
    id text NOT NULL,
    person text NOT NULL,
    channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
    address text NOT NULL,
    body text NOT NULL,
    state text NOT NULL DEFAULT 'queued'
      CHECK (state IN ('queued', 'sent', 'retrying', 'failed')),
    provider_id text,
    provider_status text,
    template boolean NOT NULL DEFAULT false,
    error text,
    attempts integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id)
  )`,
  `CREATE INDEX IF NOT EXISTS outbound_provider_id_idx ON outbound (provider_id)
     WHERE provider_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS outbound_sender_idx ON outbound (channel, address, created_at)`,
  `CREATE INDEX IF NOT EXISTS outbound_created_at_idx ON outbound (created_at)`,
  // The Slack bot's state (src/lib/chat-state.ts), the Chat SDK's state interface over
  // one table: a row per thread subscription, thread lock, cached value, list and
  // queue, keyed by its kind and key, its value as jsonb, a lock's token, and when it
  // expires (null for never); the nightly job deletes what expired, and a subscription
  // idle for retention.conversations days.
  `CREATE TABLE IF NOT EXISTS chat_state (
    kind text NOT NULL
      CHECK (kind IN ('subscription', 'lock', 'value', 'list', 'queue')),
    key text NOT NULL,
    value jsonb,
    token text,
    expires_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, key)
  )`,
  `CREATE INDEX IF NOT EXISTS chat_state_expires_at_idx ON chat_state (expires_at)
     WHERE expires_at IS NOT NULL`,
  // Recordings attached to a request (src/lib/recordings.ts): only what WorkBot read from
  // them, a note per frame and the timeline, never the video. seconds is null when the
  // file doesn't state its length.
  `CREATE TABLE IF NOT EXISTS recordings (
    id uuid PRIMARY KEY,
    request_id uuid NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
    name text NOT NULL,
    seconds double precision,
    scenes jsonb NOT NULL,
    summary jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    seq bigint GENERATED ALWAYS AS IDENTITY
  )`,
  `CREATE INDEX IF NOT EXISTS recordings_request_id_idx ON recordings (request_id, created_at)`,
  // Documents a request was filed from (src/lib/documents.ts): the record WorkBot read
  // from each, its confidence per field and the fields to review, never the file itself.
  `CREATE TABLE IF NOT EXISTS documents (
    id uuid PRIMARY KEY,
    request_id uuid NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
    type text NOT NULL,
    name text NOT NULL,
    data jsonb NOT NULL,
    confidence jsonb NOT NULL,
    review jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    seq bigint GENERATED ALWAYS AS IDENTITY
  )`,
  `CREATE INDEX IF NOT EXISTS documents_request_id_idx ON documents (request_id, created_at)`,
  // Spreadsheets an agent uploaded on /admin/sheets (src/lib/sheets.ts): the file, its
  // columns (name, header, type) and its Total row's check, kept for retention.sheets days.
  `CREATE TABLE IF NOT EXISTS sheets (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    bytes bytea NOT NULL,
    uploaded_by text NOT NULL,
    row_count integer NOT NULL,
    columns jsonb NOT NULL,
    totals jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  // Documents waiting to be read, reviewed and filed by the document-approval workflow
  // (src/lib/inbox.ts, src/inngest/document-approval.ts): the file's bytes, where the
  // workflow is (status), what it read, and the request the document became. Each step
  // writes its outcome here, so a dashboard reads this table, not the engine.
  `CREATE TABLE IF NOT EXISTS inbox (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    media_type text NOT NULL,
    bytes bytea NOT NULL,
    uploaded_by text NOT NULL,
    status text NOT NULL DEFAULT 'received',
    kind text,
    record jsonb,
    confidence jsonb,
    review jsonb,
    request_id uuid REFERENCES requests (id) ON DELETE SET NULL,
    error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    seq bigint GENERATED ALWAYS AS IDENTITY
  )`,
  `CREATE INDEX IF NOT EXISTS inbox_status_idx ON inbox (status, updated_at)`,
  // The outbox (src/lib/notify.ts): the messages a mail or chat integration would send.
  `CREATE TABLE IF NOT EXISTS notifications (
    id uuid PRIMARY KEY,
    recipient text NOT NULL,
    message text NOT NULL,
    link text,
    created_at timestamptz NOT NULL DEFAULT now(),
    seq bigint GENERATED ALWAYS AS IDENTITY
  )`,
  `CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON notifications (recipient, created_at)`,
  // One row per model call (src/lib/tracing.ts): who it was for (tenant), what made it
  // (name), the prompt's version, its tokens (cached: input read from the prompt cache),
  // dollars and milliseconds (null when untimed), and whether it failed, with the error.
  `CREATE TABLE IF NOT EXISTS traces (
    time timestamptz NOT NULL DEFAULT now(),
    tenant text NOT NULL,
    name text NOT NULL,
    prompt text NOT NULL,
    model text NOT NULL,
    input integer NOT NULL,
    output integer NOT NULL,
    cached integer NOT NULL,
    dollars double precision NOT NULL,
    ms integer,
    ok boolean NOT NULL,
    error text,
    seq bigint GENERATED ALWAYS AS IDENTITY
  )`,
  `CREATE INDEX IF NOT EXISTS traces_time_idx ON traces (time DESC)`,
  // Versions of each prompt (src/lib/prompts.ts): its text, a note on what changed, and
  // its share of the traffic, a whole percent; a prompt's shares add up to 100. Version 1
  // is seeded from the code on first use. The primary key is the one lookup per request.
  `CREATE TABLE IF NOT EXISTS prompts (
    name text NOT NULL,
    version integer NOT NULL,
    text text NOT NULL,
    note text NOT NULL,
    share integer NOT NULL CHECK (share BETWEEN 0 AND 100),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (name, version)
  )`,
  // The prompt version each chat started with, so a new split never changes a chat's
  // system prompt mid-conversation. The chat id comes from the browser: stored hashed.
  `CREATE TABLE IF NOT EXISTS chat_prompts (
    tenant text NOT NULL,
    chat text NOT NULL,
    name text NOT NULL,
    version integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant, chat, name)
  )`,
  `CREATE INDEX IF NOT EXISTS chat_prompts_created_at_idx ON chat_prompts (created_at)`,
  // When a chat's pin was last used: a chat in use keeps its version past 30 days, and
  // only pins of chats left untouched are pruned, as chat_notes are.
  `ALTER TABLE chat_prompts ADD COLUMN IF NOT EXISTS used_at timestamptz NOT NULL DEFAULT now()`,
  `CREATE INDEX IF NOT EXISTS chat_prompts_used_at_idx ON chat_prompts (used_at)`,
  // Pins are pruned by used_at now: the created_at index only slowed every new pin.
  `DROP INDEX IF EXISTS chat_prompts_created_at_idx`,
  // The copy of the customer's tickets (src/lib/tickets.ts), one shape for every source:
  // the id was owner/repo#number (re-keyed to source#key below), labels a JSONB array of
  // names, updated_at the source's.
  `CREATE TABLE IF NOT EXISTS tickets (
    id text PRIMARY KEY,
    source text NOT NULL,
    number integer NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    state text NOT NULL,
    assignee text,
    labels jsonb NOT NULL,
    link text NOT NULL,
    updated_at timestamptz NOT NULL
  )`,
  // When each repository was last pulled (source is its `owner/repo#` id prefix), how
  // many tickets that pull brought, and (newest, added below) where the next one starts.
  `CREATE TABLE IF NOT EXISTS syncs (
    source text PRIMARY KEY,
    pulled_at timestamptz NOT NULL,
    count integer NOT NULL
  )`,
  // One row per write to a ticketing system, by kind (file, comment) and the caller's
  // key: claimed first, then given the number and link the write made, so the same key
  // again returns that result. created_at is the first claim, claimed_at the latest,
  // and claim the latest claimer's random token: only that caller may give the key back.
  `CREATE TABLE IF NOT EXISTS filings (
    kind text NOT NULL,
    key text NOT NULL,
    number integer,
    link text,
    created_at timestamptz NOT NULL DEFAULT now(),
    claimed_at timestamptz NOT NULL DEFAULT now(),
    claim text NOT NULL,
    PRIMARY KEY (kind, key)
  )`,
  // Values kept by `cached()` (src/lib/cache.ts), one per tenant and key, as JSON text
  // (postgres.js would encode a string bound to jsonb a second time), with when they
  // were fetched.
  `CREATE TABLE IF NOT EXISTS cache (
    tenant text NOT NULL,
    key text NOT NULL,
    value text NOT NULL,
    fetched_at timestamptz NOT NULL,
    PRIMARY KEY (tenant, key)
  )`,
  // One row per read of the cache: its outcome and the age, in ms, of the value it
  // served (0 for a miss, which serves a value just fetched).
  `CREATE TABLE IF NOT EXISTS cache_reads (
    time timestamptz NOT NULL DEFAULT now(),
    tenant text NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('hit', 'stale', 'miss')),
    age_ms bigint NOT NULL CHECK (age_ms >= 0)
  )`,
  `CREATE INDEX IF NOT EXISTS cache_reads_time_idx ON cache_reads (time)`,
  // For deleting values fetched over a day ago without scanning every page.
  `CREATE INDEX IF NOT EXISTS cache_fetched_at_idx ON cache (fetched_at)`,
  // Tickets in the one shape of src/lib/unified.ts: the source's own key (an issue's
  // number, a request's uuid), the team and priority, and what the rules changed.
  `ALTER TABLE tickets ADD COLUMN IF NOT EXISTS key text`,
  `ALTER TABLE tickets ADD COLUMN IF NOT EXISTS team text`,
  `ALTER TABLE tickets ADD COLUMN IF NOT EXISTS priority text`,
  `ALTER TABLE tickets ADD COLUMN IF NOT EXISTS applied jsonb NOT NULL DEFAULT '[]'`,
  // Runs once, while tickets still has number: re-keys the owner/repo#N rows to
  // github#N and drops number. The copy holds one repository; should rows of an earlier
  // one share a number, only one is kept, since the next pull brings back what's gone.
  `DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'tickets' AND column_name = 'number') THEN
      DELETE FROM tickets a USING tickets b WHERE a.number = b.number AND a.id < b.id;
      UPDATE tickets SET id = 'github#' || number, key = number::text;
      ALTER TABLE tickets DROP COLUMN number;
      ALTER TABLE tickets ALTER COLUMN key SET NOT NULL;
    END IF;
  END $$`,
  // People from every source (src/lib/unified.ts): an id of source#key (github#<login>,
  // document#<lower-cased email>), so a login and a sender never merge, and what the
  // rules changed. The phone is in E.164 when the rules could read it.
  `CREATE TABLE IF NOT EXISTS contacts (
    id text PRIMARY KEY,
    source text NOT NULL,
    name text,
    email text,
    phone text,
    company text,
    applied jsonb NOT NULL DEFAULT '[]'
  )`,
  `CREATE INDEX IF NOT EXISTS contacts_phone_idx ON contacts (phone)`,
  // The newest updated_at a repository's pulls have seen: where the next pull starts,
  // so a copy file_ticket writes of a new issue can't move it past older changes.
  `ALTER TABLE syncs ADD COLUMN IF NOT EXISTS newest timestamptz`,
  // How fresh the copy stays (src/lib/tickets.ts): one row per issue change a webhook
  // or a pull brought, with its lag in whole seconds (from the issue's updated_at), and
  // one per reconciliation with how many issues it found missed and gone (no lag).
  `CREATE TABLE IF NOT EXISTS sync_log (
    time timestamptz NOT NULL DEFAULT now(),
    kind text NOT NULL CHECK (kind IN ('webhook', 'pull', 'reconcile')),
    lag_s integer CHECK (lag_s >= 0),
    missed integer CHECK (missed >= 0),
    gone integer CHECK (gone >= 0),
    CHECK ((kind = 'reconcile') = (lag_s IS NULL)),
    CHECK ((kind = 'reconcile') = (missed IS NOT NULL AND gone IS NOT NULL))
  )`,
  `CREATE INDEX IF NOT EXISTS sync_log_time_idx ON sync_log (time)`,
  // Who may sign in (src/lib/auth.ts): people and services, each with one role, each
  // holding keys; a key is kept only as its sha256 hash, and so is a session's token.
  // A session belongs to the key that started it, so revoking the key ends it.
  `CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    kind text NOT NULL CHECK (kind IN ('person', 'service')),
    role text NOT NULL CHECK (role IN ('viewer', 'employee', 'agent', 'admin')),
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS keys (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    hash text NOT NULL UNIQUE CHECK (hash ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id uuid PRIMARY KEY,
    key_id uuid NOT NULL REFERENCES keys (id) ON DELETE CASCADE,
    hash text NOT NULL UNIQUE CHECK (hash ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
  )`,
  // A person's own token for a service (src/lib/credentials.ts), sealed by
  // src/lib/secrets.ts: only ciphertext and its key's fingerprint, never the token.
  `CREATE TABLE IF NOT EXISTS credentials (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    service text NOT NULL CHECK (service IN ('github')),
    fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{16}$'),
    sealed text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
  )`,
  // One live token per person and service.
  `CREATE UNIQUE INDEX IF NOT EXISTS credentials_live
    ON credentials (user_id, service) WHERE revoked_at IS NULL`,
  // A document's original goes 30 days after its run ends (src/lib/retention.ts); the
  // row, its record and its request stay, with no bytes.
  `ALTER TABLE inbox ALTER COLUMN bytes DROP NOT NULL`,
  // For the nightly delete of expired sessions, without reading every one.
  `CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at)`,
];

/**
 * The knowledge chunks (src/lib/knowledge.ts). The owner runs these after SCHEMA and
 * before TENANCY, and skips them when the server offers no pgvector, so the rest of the
 * app works there; search then fails until the extension is installed.
 * `embedding` is `vector(1024)`, voyage-3.5's size: a model of another size needs a
 * column of that size (EMBEDDING_DIMENSIONS).
 */
export const CHUNKS_SCHEMA: readonly string[] = [
  `CREATE EXTENSION IF NOT EXISTS vector`,
  `CREATE TABLE IF NOT EXISTS chunks (
    id text PRIMARY KEY,
    path text NOT NULL,
    section text NOT NULL,
    title text NOT NULL,
    heading text NOT NULL,
    position integer NOT NULL,
    content text NOT NULL,
    document_hash text NOT NULL,
    tsv tsvector GENERATED ALWAYS AS (
      to_tsvector('english', title || ' ' || heading || ' ' || content)
    ) STORED,
    embedding vector(${EMBEDDING_DIMENSIONS})
  )`,
  `CREATE INDEX IF NOT EXISTS chunks_path_idx ON chunks (path)`,
  `CREATE INDEX IF NOT EXISTS chunks_section_idx ON chunks (section)`,
  `CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin (tsv)`,
];

/** The connection's tenant, or null when app.tenant is unset or empty: never "". */
const CURRENT_TENANT = `nullif(current_setting('app.tenant', true), '')`;

/** CURRENT_TENANT quoted for a string inside a DO block's `format`. */
const TENANT_SQL = CURRENT_TENANT.replaceAll("'", "''");

/**
 * The tables the CREATE TABLE statements among `statements` create, in order; a CREATE
 * TABLE whose name it can't read throws, so no table is left out unseen.
 */
export function tablesOf(statements: readonly string[]): string[] {
  return statements
    .filter((statement) => statement.startsWith("CREATE TABLE"))
    .map((statement) => {
      const table = /^CREATE TABLE IF NOT EXISTS (\w+)/.exec(statement)?.[1];
      if (!table)
        throw new Error(`Can't read the table in: ${statement.slice(0, 80)}`);
      return table;
    });
}

/**
 * The tables keyed by something other than the tenant, and their key without it: each
 * key gets the tenant in front, so two tenants can hold the same issue, login, prompt,
 * cache key or entity id. Tables no other table points at; requests, which notes and
 * recordings reference, keep their uuid key.
 */
const NATURAL_KEYS: readonly [table: string, columns: string][] = [
  ["tickets", "id"],
  ["contacts", "id"],
  ["chunks", "id"],
  ["prompts", "name, version"],
  ["chat_prompts", "caller, chat, name"],
  ["cache", "caller, key"],
  ["syncs", "source"],
  ["filings", "kind, key"],
  ["chat_notes", "visitor, chat"],
  ["conversations", "id"],
  ["channels", "channel, address"],
  ["link_codes", "hash"],
  ["outbound", "id"],
  ["chat_state", "kind, key"],
  // Every generated entity, a later one included: two tenants may hold the same id.
  ...tablesOf(ENTITY_TABLES).map((table): [string, string] => [table, "id"]),
];

/**
 * The last statements, run by the owner after every other (db.ts), so they cover every
 * table there is, a table added later included, without a statement of its own:
 *
 * 1. The column that held the caller (a visitor, `terminal`, `workflow`, …) is renamed
 *    `caller`, only where `caller` is still missing: a guard on `tenant` being there
 *    would rename the column step 3 adds, on the second start.
 * 2. The role the app queries as, `workbot_app`: no login, no table of its own, no
 *    bypass of row-level security. The owner may become it (`role=workbot_app`).
 * 3. Every table gets `tenant`, the customer whose deployment wrote the row, which
 *    defaults to the connection's app.tenant; row-level security, enabled and forced
 *    (the owner too); and one policy that shows and accepts only that tenant's rows. An
 *    unset or empty app.tenant is null, so such a connection reads and writes nothing.
 *    Rows already there take the owner's app.tenant when the column is added.
 * 4. The tenant joins every natural key (NATURAL_KEYS), and memories' (visitor, text).
 *
 * The separation holds against the app's own queries, not against someone with the
 * owner's credentials, who can set app.tenant or connect as the owner. Nor does it hold
 * against SQL the app was tricked into running: the app's connection logs in as the
 * owner and steps down, so such SQL could step back (RESET ROLE) or set app.tenant. A
 * login of its own for workbot_app would close the first; nothing here closes the
 * second.
 */
export const TENANCY: readonly string[] = [
  `DO $$ DECLARE t text; BEGIN
    FOREACH t IN ARRAY ARRAY['traces', 'chat_prompts', 'cache', 'cache_reads'] LOOP
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'public' AND table_name = t
                       AND column_name = 'caller') THEN
        EXECUTE format('ALTER TABLE %I RENAME COLUMN tenant TO caller', t);
      END IF;
    END LOOP;
  END $$`,
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'workbot_app') THEN
      CREATE ROLE workbot_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
    END IF;
  END $$`,
  `GRANT workbot_app TO current_user`,
  // Only the work a table still needs, so a start on a set-up database takes no lock.
  `DO $$ DECLARE t record; BEGIN
    FOR t IN SELECT c.relname AS name, c.relrowsecurity AS enabled,
                    c.relforcerowsecurity AS forced
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind = 'r' LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_attribute
                     WHERE attrelid = format('%I', t.name)::regclass
                       AND attname = 'tenant' AND NOT attisdropped) THEN
        EXECUTE format('ALTER TABLE %I ADD COLUMN tenant text NOT NULL DEFAULT ${TENANT_SQL}', t.name);
      END IF;
      IF NOT t.enabled THEN
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t.name);
      END IF;
      IF NOT t.forced THEN
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t.name);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_policies
                     WHERE schemaname = 'public' AND tablename = t.name
                       AND policyname = 'tenant') THEN
        EXECUTE format(
          'CREATE POLICY tenant ON %I USING (tenant = ${TENANT_SQL}) WITH CHECK (tenant = ${TENANT_SQL})',
          t.name
        );
      END IF;
      -- A list of privileges is true when any is held, so each is checked.
      IF NOT (SELECT bool_and(has_table_privilege('workbot_app', format('%I', t.name), p))
              FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p) THEN
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO workbot_app', t.name);
      END IF;
    END LOOP;
  END $$`,
  `GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO workbot_app`,
  `DO $$ DECLARE k text[]; BEGIN
    FOREACH k SLICE 1 IN ARRAY ARRAY[${NATURAL_KEYS.map(([table, columns]) => `['${table}', '${columns}']`).join(", ")}] LOOP
      IF to_regclass(k[1]) IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.conrelid = to_regclass(k[1]) AND c.contype = 'p' AND a.attname = 'tenant'
      ) THEN
        EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', k[1], k[1] || '_pkey');
        EXECUTE format('ALTER TABLE %I ADD PRIMARY KEY (tenant, %s)', k[1], k[2]);
      END IF;
    END LOOP;
  END $$`,
  `ALTER TABLE memories DROP CONSTRAINT IF EXISTS memories_visitor_text_key`,
  `CREATE UNIQUE INDEX IF NOT EXISTS memories_tenant_visitor_text_idx ON memories (tenant, visitor, text)`,
  // How the model read a document (route in extract.ts): its text or the file itself.
  // Null for one stored before the two paths.
  `ALTER TABLE documents ADD COLUMN IF NOT EXISTS path text CHECK (path IN ('text', 'file'))`,
];

/**
 * The database schema: the statements written by hand, then the generated entities'
 * tables (`pnpm generate`), each idempotent. The owner runs CHUNKS_SCHEMA and TENANCY
 * after them (db.ts).
 */
export const SCHEMA: readonly string[] = [...BASE_SCHEMA, ...ENTITY_TABLES];
