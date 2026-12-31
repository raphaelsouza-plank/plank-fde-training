# What each module does

The modules of WorkBot, one entry each: what it does, its limits and the rules it keeps.
`AGENTS.md` lists the folders; read the entries here for the modules you touch.

- `src/app/`: routes only (`page.tsx`, `layout.tsx`, `route.ts`), plus files used by a single route
- `src/components/ui/`: shadcn/ui primitives; add them with the shadcn CLI, don't hand-write them
- `src/components/`: shared app components
- `src/lib/`: shared logic and utilities that render nothing
- `src/lib/customer-id.ts`: `DEFAULT_CUSTOMER` (`fieldstone-supply`) and `CUSTOMER_ID`, the
  shape of a customer's id, shared by `config.customer` and the MCP database server,
  which can't load config in plain Node
- `src/lib/config.ts`: the only module that reads `process.env`
- `src/lib/github-webhook.ts`: GitHub's webhook for the copy, behind
  `/api/webhooks/github`. `signatureMatches(secret, body, header)` is true only when the
  header is `sha256=` and the HMAC-SHA256 hex of the raw body under
  `config.githubWebhookSecret` (GITHUB_WEBHOOK_SECRET), compared with `timingSafeEqual`
  after a length check. `receiveIssueEvent(event)` applies an issues event with
  `applyIssueChange` (`src/lib/tickets.ts`) only when its `repository.full_name` is
  `config.githubRepo` (GITHUB_REPO, case ignored; it needs no token), and otherwise
  changes nothing. `IssueEventSchema` is the delivery's contract (`IssueSchema`, with
  `state` open or closed and `updated_at` an ISO date with an offset, at most a day
  ahead, so one bad delivery can't freeze a row against every later version), which the route's `types.ts`
  reuses. The route answers 401 before parsing anything when the secret is unset, the
  signature is missing or wrong, or the body is over 1 MB (it can't be checked), 204 to
  a signed delivery of another event or repository, 400 to a signed body that isn't
  JSON or breaks the contract, 503 when the copy can't be written, and 204 once applied
- `src/lib/twilio.ts`: Twilio for SMS and WhatsApp, on fetch and node:crypto (no Twilio
  package). `signatureMatches(url, params, header)` checks X-Twilio-Signature: the base64
  HMAC-SHA1, under `config.twilio.authToken`, of the public URL (`config.appUrl`,
  APP_URL, with the request's path and query, since a server behind a proxy sees
  another) followed by each form field's name and value, sorted by name, compared in
  constant time; false without an account, APP_URL or a header. `readSigned(request)`
  reads a webhook's form (at most 64 KB, `MAX_WEBHOOK_BYTES`; bigger counts as
  unsigned) and returns it only when signed. `InboundFormSchema` reads Twilio's form
  into `InboundSchema` (`id`, the message's SM/MM id; `channel`, whatsapp when From
  starts `whatsapp:`, else sms; `address`, E.164; `text`, 1 to 10,000 characters, so a
  picture alone doesn't parse). `send(message)` posts one message to
  `<TWILIO_API_URL>/2010-04-01/Accounts/<sid>/Messages.json` (Basic auth, a body or a
  template's `ContentSid`, and `StatusCallback` at `STATUS_PATH` on APP_URL, 15 s
  timeout) and answers Twilio's id, or the reason and whether a retry may pass (a 429, a
  5xx or no answer); `unsigned()` is the 401 both webhooks answer; without an account (`NO_ACCOUNT`, "no Twilio account is
  configured") or APP_URL it fails for good before any request. `TWILIO_API_URL` is
  https (http only on localhost, for the tests' stand-in in `src/lib/fixtures/twilio.ts`)
  and `api.twilio.com` by default
- `src/lib/outbound.ts`: the replies sent by SMS and WhatsApp, in `outbound`, keyed by
  Twilio's id of the message each answers. `queue(reply)` stores one once, as the person
  `receive` answered for. `deliver(id)` sends it
  once: one with Twilio's id (`provider_id`) is never sent again and a failed one stays
  failed; no account fails at once with `NO_ACCOUNT`; an address that sent STOP gets
  nothing, template included; the sending number is the customer's `phone` setting; on
  WhatsApp, free text only within `WHATSAPP_WINDOW_HOURS` (24) of the address's last
  message (`channels.last_seen`), past it the approved template
  (`TWILIO_WHATSAPP_TEMPLATE`, no variables) or a failure with that reason, and never to
  someone who never wrote on WhatsApp. Twilio's id is stored in the statement right after
  the send, which keeps small but doesn't close the window for a second send after a
  crash. A 429 or a 5xx is recorded (`retrying`, the error, `attempts`) and thrown as
  `ProviderBusy`; any other refusal fails for good with Twilio's code. `giveUp` fails a
  reply after the workflow's last retry unless Twilio took it. `recordStatus` keeps
  Twilio's latest word (`StatusReportSchema`, from `/api/webhooks/twilio/status`, which
  answers 404 to a report about no reply, one that beats the stored id included), never
  one behind a further one (`sent` after `delivered`), and its `ErrorCode`.
  `repliesLastHour` counts an address's replies for the hourly cap, and `listOutbound`
  lists the newest for `/admin/channels` (employees and above)
- `src/lib/customer.ts`: the customer this deployment serves, read from
  `content/customers/<CUSTOMER>.json` (`config.customer`, `fieldstone-supply` when
  unset; `readCustomerFile` reads it and its `.rules` through `readContentFile`, which reads any `content/` file from the working folder, and throws with the path
  when one is missing or isn't JSON) as the module loads: its name and what it is, the
  assistant's name, its teams (each with the lines the triage files to it), `filing` (the team for an
  invoice, a complaint, a question, any other email, a letter, a job posting, a contract, and
  `other` for a record that can't be read), its document owners (each with what to ask
  it, when the system prompt names it), the sections customers may read, the research
  remit and `settings`, the overrides `src/lib/settings.ts` checks. Team and owner ids are lowercase a to z and unique, and every filing rule names
  a team; a mistake throws on load with a message naming it, and there is no built-in
  fallback. Server only: it reads config, so a client component gets the assistant's
  name and the teams it shows as props. CUSTOMER is read when the app starts and pages
  prerendered at build carry the build's customer, so a tenant is a build. `teamList` is the team ids as a phrase for the prompts, `routingLines` the triage's `team: line` rules, `askableOwners` the owners with `answers` (the system prompt names them and they own the policies), `ids` and `labelsOf` turn a list into `z.enum` ids and an id-to-label record, and `unique` adds a "named twice" issue for each repeated id (`rules.ts` uses it too). The section names it checks `readableSections` against are in `src/lib/sections.ts`, a module with no imports, which `knowledge.ts` re-exports. Every module
  that names the company, its teams or its owners reads them from here, and
  `systemPromptFor(customer)` in `src/lib/system-prompt.ts` builds the chat's prompt
- `content/knowledge/<section>/<slug>.md`: the knowledge base, 52 Markdown documents in
  5 sections (`policies`, `manuals`, `it`, `faq`, `people`), each with front matter
  (`title`, `owner`, `updated`, and `summary` for policies) and `##` headings that stand
  on their own, since search returns headings. Only `src/lib/knowledge.ts` reads them;
  `src/lib/policies.ts` is a view of the policies section, which `/policies` shows. The
  folder's `AGENTS.md` has the rules
- `src/lib/knowledge.ts` also searches them: `listDocuments`, `getDocument(path)`
  (`<section>/<slug>`), `chunksOf(document)` (the opening paragraph and one chunk per
  `##` heading), `indexKnowledge(embedder?)`, `find(query, embedder, sections?)` and
  `grep(pattern, path?)` over the raw text. `indexKnowledge` writes the `chunks` table
  (`CHUNKS_SCHEMA` in `src/lib/schema.ts`, which the owner applies and skips on a server
  without pgvector, so the rest of the app runs there; row-level security keeps each
  tenant's chunks, so a search ranks only its own): a tsvector for words and, given an embedder, a
  `vector(1024)` embedding, voyage-3.5's size; a model of another size needs a column of
  that size. It is idempotent per document path: a changed document's chunks are
  replaced, the rest left alone. The first `find` on an empty table builds the index.
  `find` searches by meaning (cosine) when the chunks carry embeddings and an embedder is
  given, and otherwise by words (a tsquery matching any of the question's words, ranked
  by how many match); both only in the allowed sections, and the result names its mode
- `src/lib/embeddings.ts`: `getEmbedder()`, Voyage AI's voyage-3.5 over `fetch`, only
  when `VOYAGE_API_KEY` is set (null otherwise)
- `public/`: static files served as-is
- `cli/`: terminal programs run with plain Node (`cli/chat.ts`); their logic lives in
  `src/lib/` (`session.ts`, `chat-commands.ts`) so it is unit tested. They run with
  `--conditions=react-server`, under which `server-only` is an empty module, so they can
  load `config`, the database and the tools; client components still can't. Every module
  on that path imports the others with relative `./x.ts` paths, not `@/`, which plain
  Node can't resolve
- `src/lib/settings.ts`: the settings in levels and the one place their precedence is
  decided. `DEFAULTS` is `content/defaults.json` (every task's routes, `pageMaxAgeMs`
  for read_url's cache, `phone`, the number SMS and WhatsApp reach the assistant at, in
  E.164 form or null, and `retention`, the days each of `RETAINED` is kept: whole
  days, at least 1), parsed with `SettingsSchema`; a customer's `settings` are
  `OverridesSchema` (any field, any task's chain, any retention window no longer than
  the default's, so a customer can shorten one and never lengthen it); both are strict, so an unknown field,
  task or route, an empty chain or a route named twice in one throws on load, naming the
  file. `resolve(defaults, overrides, env)` takes the defaults, each customer field in
  its place (a chain whole, a retention window on its own), then each ROUTES route first in its task's chain;
  `parseRoutes` reads ROUTES and throws for a pair that names no task or no route, or a
  task twice, listing `TASKS` and `allRoutes`. The route vocabulary (`TASKS`, `SIZES`,
  `PROVIDER_NAMES`, `Route`, `Chain`) lives here; `routing.ts` re-exports it. User
  preferences, a fourth level, are not built
- `src/lib/rules.ts`: the rules engine, parsed as the module loads from the product's
  rules, `content/rules.rules`, which name no team, then the served customer's,
  `content/customers/<id>.rules`, which may name its teams, both in the rule language
  (`src/lib/rule-language.ts`); `parseRules(text, file, teams, taken)` reads one, and `parseCustomerRules(text, file)` reads one as the served customer's (its teams, no product rule's id). Each rule has an id, the kind of record it runs `on` (`contact`, `ticket` or
  `invoice`), the conditions that must all hold (`matches`, a pattern on a string field,
  case ignored, compiled once at load; `missing`, absent, null or blank; `over`, a
  number above a value) and its actions (`set` a field; `normalizePhone`, a field's
  phone in E.164; `companyFromEmail`, `company` set to the domain of `email`,
  lowercased; `flag`, a `{ team, reason }` added once to the `flags` list, left alone
  when `flags` isn't a list). An id used twice in a file (checked with `unique` from `customer.ts`) or
  across the two, a pattern that isn't a regular expression, a product rule that names
  a team, or a customer rule whose `set team` or `flag` names a team not in
  `customer.ts` throws on load with a message naming the file and the rule. `applyRules(on, record, list = rules)`
  runs that kind's rules (or only `list`'s, as a dry run does) in file order over a copy, each seeing the changes before it,
  and returns `{ record, applied }`, one `{ rule, field, from, to }` per change; a value
  left as it was is no change. Fieldstone Supply's 6: the product's phone in E.164 and company
  from the email, then its own three routing rules on the title (finance, then support, then operations, each
  only while `team` is missing, so the first match wins and a routed record is left
  alone) and a flag for the finance lead on an invoice whose `total` is over 5,000, in
  any currency. `normalizePhone(raw)` gives E.164, or null for a character that isn't
  digits, spaces, `( ) . -` or a leading `+` (an extension such as `x12`), for fewer
  than 7 digits, or for a leading 0 and no `+`; 10 digits are taken as North American, a
  leading `+` keeps its country code.
- `src/lib/rule-language.ts`: the rule language the rules files are written in, an Ohm
  grammar (`ohm-js`; the BNF is in `docs/config.md`). `readRules(text, file)` turns a
  file into the plain rule objects `rules.ts` checks with its schema, and throws
  `<file> isn't a rules file: Line L, col C: Expected …` at the first place the text
  stops making sense. Keywords are lexical rules and a name is never one, so
  `rule on on contact` fails where it stands; `#` starts a comment to the end of its
  line; in a string `\"` and `\\` decode and any other escape keeps its backslash, so a
  pattern's `\b` is written as it is. `GRAMMAR` is the Ohm source, which a rule proposal shows the model. It checks the shape only: kinds, teams and ids are
  the schema's job. `printRules(rules)` writes rules back, one block each, escaping a
  quote and only a backslash that would read as an escape, so reading what it prints
  gives the same rules; it throws on a line break in a string, which the language
  can't hold and the schema refuses. `isName` and `isNumber` ask the grammar itself whether a
  name or a number reads back; `RuleSchema` in `rules.ts` accepts only those (no keyword as a name, no exponent, no -0), so every rule the
  schema accepts prints and reads back the same
- `src/lib/rule-proposal.ts`: rules the model proposes, for `pnpm rule` (`cli/rule.ts`).
  `proposeRule(sentence, model)` shows the model the grammar (`GRAMMAR`), the fields of
  each kind (typed against the ticket and contact shapes, and the invoice schema's keys),
  the customer's teams and the rules files as they are, and `checkProposal` reads its
  answer: `readRules` (the line and column), exactly one rule, a rule that would do
  something once stored and run fast (its fields are its kind's, a `flag` only on an
  invoice, `company from email` only on a contact, a pattern of at most 200 characters
  with no repeated group that repeats or alternates inside, like `(a+)+` or `(a|aa)+`: `backtracks`), then the customer's rules file with the printed
  rule appended through `parseCustomerRules` (an id any rule has, an unknown team, a bad
  pattern), or a `RefusedRule` with why. A refused answer goes back with its error once
  (`PROPOSAL_ATTEMPTS`, 2 calls at most, 1,000 output tokens each); a second refusal
  throws with both errors; a failed model call throws as it is, with `maxRetries: 0`.
  `proposalModel()` is the `generate` route's first model alone, without its fallback
  chain. Never patched up: the proposal's text is the rule as `printRules` writes it.
  `dryRun(rule)` applies the rule alone to up to 100 stored records of its kind (the
  newest tickets and invoices, the first contacts by id, which keep no time), only
  reading, and lists each it would change with its `applied`, leaving out a contact
  field that already holds a value (`upsertContact` keeps it). `approve(proposal)` reads
  the file again and appends the rule only after the file as it will be passes the same
  check, so the rules there stay byte for byte and the file still loads; the app reads
  it at its next start. `ruleOptions` reads the CLI's sentence (1 to 500 characters) and
  `--approve`, throwing one error with every mistake; `isYes` reads the CLI's "Append
  this rule?" answer; `formatDryRun` prints a dry run. Calls are traced under
  `PROPOSAL_TENANT` (`rules`)
- `src/lib/entity-model.ts`: an entity's description, `content/entities/<name>.json`.
  `EntitySchema` takes a lowercase `name` and `plural` (a letter, then letters or digits,
  words joined by one `_`, at most 40; not one of Postgres's reserved words, such as
  `order` or `user`, since the generated SQL doesn't quote names; the name not `tables`
  or `pages`, the index files), an `access` of `employee` or `customer`, and 1 to 30
  `fields`, each a name under the same rules (not `id`, `created_at` or `seq`, which
  every table has) and a type: `text` (`required`, `max` 1 to 10,000,
  `TEXT_MAX` 200 by default), `number` or `email` (`required`), or `boolean` (never
  required). Every key it doesn't name is refused. `readEntities(files, takenTables)`
  reads all the descriptions or none, throwing an `EntityError` that names the file and
  the reason: not JSON, the schema's refusal, a file not named `<name>.json`, a name or
  plural two entities share, or a plural that is a table written by hand.
  `formFieldsOf` gives the fields as the form and table show them (`FormField`, safe for
  the browser); `labelOf`, `pascalOf` and `apiPathOf` the names and the route's path
- `src/lib/entity-generator.ts`: the files of the entities, as template strings
  (`generate(entities)`, by path, unformatted): per entity its module, its route's
  `types.ts`, `route.ts` and `route.test.ts`, and its admin `page.tsx` and `actions.ts`,
  plus `src/lib/generated/tables.ts` (`ENTITY_TABLES`: a `CREATE TABLE IF NOT EXISTS` with
  `id`, `created_at` and `seq`, then one `ALTER TABLE` adding each field's column if it is
  missing, and an index on `created_at`) and `pages.ts` (`ENTITY_PAGES`), which import nothing. Each file starts
  with `GENERATED`, and `isGenerated` tells one from a file written by hand. The module's
  new-record schema is a `z.strictObject` with a message a person reads per field ("Name is
  required."); an optional text that is empty is stored as null; a required field is
  required by the schema, not the column, so a field can be added to a table that has
  rows. A stored record is read back through its own schema, which the route's
  `types.ts` extends for JSON, and `create` checks its input again where it reaches the
  database. The generated route is one call to `entityRoute` with the entity's `access`,
  the page's action one to `addRecord` after `requireUser("employee")`, and the page
  checks a viewer first and shows the form only to an employee or above. The generated
  test creates a record from a valid body with an employee's key, refuses each required
  field missing, each field's wrong values, an unknown field and a body that isn't JSON,
  and, for an employee entity, a call without a key (401) and a viewer's POST (403),
  and checks nothing was stored
- `src/lib/entity-files.ts`: `pnpm generate`'s work (`cli/generate.ts`).
  `generateFiles(root, check)` reads the descriptions, generates and formats the files
  with the repo's Prettier, and writes those that changed, removing the generated files
  no description gives (with their folders, once empty); with `check` it writes nothing
  and lists each generated file that differs, is missing or is left over (`problems`).
  It throws before writing, naming the description, when a description is refused,
  a file it would write wasn't generated, or a file in `content/entities/` isn't a
  lowercase `<name>.json` (hidden files left out). The tables written by hand, which no plural may take, are every table a source
  file under `src/` creates (`BASE_SCHEMA`, and `chunks` in `knowledge.ts`), the
  generated ones aside
- `src/lib/entities.ts`: what generated code calls at run time. `entityRoute({ one,
many, schema, create, list, access })` is a generated route's `GET` and `POST`: for an
  `employee` entity GET needs a viewer and POST an employee (`authorized`, 401 or 403
  first), a `customer` entity's are open; neither calls a model, so neither takes a turn
  of the hourly budget:
  GET lists, POST reads the JSON body (`readJson`, at most
  `MAX_BODY_BYTES`, 16 KB), checks it with the schema (400 with the issues, nothing
  stored) and answers 201 with the record, dates as ISO strings. `readForm(formData,
fields)` reads a form for the schema (text trimmed and left out when empty, a number
  as a number or NaN, a checkbox as a boolean, nothing else). `addRecord(formData, {
page, noun, fields, schema, create })` is a generated page's Server Action, open in the
  same way: it stores what the schema takes and refreshes the page, or answers every
  message with the form's values and stores nothing
- `src/lib/api-lock.ts`: the answers `/api/requests` and the generated routes share.
  `readJson(request, maxBytes)` reads a JSON body or answers the 400 (too big, not
  JSON), `invalid(issues)` is the 400, and `NO_STORE` the
  header every answer carries. It holds no lock any more: the shared key is gone, and a
  route checks its caller with `authorized` (`src/lib/auth.ts`)
- `src/lib/auth.ts`: who is calling, and what they may do (D5, fully reversed). The
  `users`, `keys` and `sessions` tables: a person or a service holds one role of `ROLES`,
  `viewer`, `employee`, `agent`, `admin`, lowest first, and `permits(user, role)` admits
  that role and those after it, never one before, and no user nothing. `createUser`
  checks the input first (`NewUserSchema`); `issueKey` makes a random `wbk_` key beside
  any the user holds and returns it once; `revokeKey` marks it revoked; `startSession`
  trades a live key for a random `wbs_` token that lasts 7 days, belonging to its key,
  after deleting every expired session;
  `endSession` deletes one. A key and a token are stored only as their sha256 hash, so
  the database holds none that works. `userOf(headers)` reads a bearer key, else the
  session cookie, and finds no user for a malformed, unknown or revoked key, an expired
  session or one whose key is revoked: revoking ends a key's sessions at once.
  `claimsKey(headers)` says whether the request sends a `wbk_` bearer at all, so a route
  that serves the public (`/api/chat`) can refuse a wrong key instead of ignoring it.
  `authorized(request, role)` is a route's check: the user, or a 401 (with
  `WWW-Authenticate: Bearer`) without one, or a 403 below the role. `listUsers` gives
  the users and their keys' dates, never a key, for `/admin/users`. Plain Node loads it
  (`pnpm users`), so it imports nothing from Next.js
- `src/lib/require-user.ts`: the check for pages and Server Actions. `currentUser()` is
  `userOf` on the request's headers, once per render (React `cache`); `requireUser(role)`
  redirects to `/sign-in` without a user and calls `forbidden()` below the role (Next.js's
  `authInterrupts`), else returns the user. Every staff page calls it first, and the
  section's `loading.tsx` shows while it does, so a page's data is read only after it;
  what a page renders by role (`permits`) is a convenience, the server check the
  boundary. `src/lib/protected.test.ts` lists every protected route, action and page with
  its role and fails on one that isn't listed
- `src/lib/sign-in.ts`: what loads anywhere, the proxy and client components included:
  `ROLES`, the `workbot_session` cookie, `SESSION_SECONDS` (7 days), `isSignedInPage`
  (`/requests`, `/dashboards`, `/voice` and `/admin`, each with what is under it), and
  `safeNext(next)`, where to go after signing in: a path on this site, resolved as a URL
  against a placeholder origin, else `/`, so `//x`, `/\x`, `https://x` and `/.//x` (whose
  dot segments fold into `//x`) stay home.
  `src/proxy.ts` sends a staff page asked for without a session cookie or a key to
  `/sign-in?next=<the page>`; it only looks for one, and the page checks it.
  `/sign-in` (`src/app/sign-in/`) sets the session in an httpOnly, SameSite=Lax cookie,
  Secure over https, and signs out from the header (`src/components/header-user.tsx`)
- `src/lib/users-command.ts`: `pnpm users` without the terminal: `runUsers(args, token)`
  parses `list`, `add`, `key`, `revoke`, `connect`, `disconnect` and `reseal` and returns
  what to print, or throws with the usage on a bad command, storing nothing. `connect
<user id>` seals the GitHub token `token()` reads from standard input (never an
  argument, so it sits in no shell history); `list` shows since when each person has
  one, never the token; `reseal` is `resealAll`
- `src/lib/secrets.ts`: `seal(secret, owner)` and `open(sealed, owner)`: AES-256-GCM
  under `config.secretsKey` (SECRETS_KEY, 32 bytes in base64), a fresh 12-byte nonce
  each time and the owner as additional data, so a sealed value copied onto another
  owner's row doesn't open. A sealed value carries `fingerprintOf(key)`, the first 16
  hex characters of the key's sha256; `open` uses SECRETS_KEY or SECRETS_KEY_PREVIOUS,
  whichever that names, and throws with a message on any other key, a damaged value
  or the wrong owner, never trying another key. Without SECRETS_KEY both throw.
  Plain Node loads it
- `src/lib/credentials.ts`: a person's own token for a service (`github` only), sealed,
  in the `credentials` table: one live token per person and service (a unique index), a
  new one replacing the last in one statement. `saveCredential` checks the token (`TokenSchema`: 20 to 255 printable ASCII characters, so no control character
  reaches an HTTP header) and seals it; `connected` and `connectedByUser` give only its
  id, user and date; `openCredential` opens it for the one call that needs it, or null;
  `revokeCredential` revokes it, and a revoked token is never read again. `resealAll()`
  moves every live token not under SECRETS_KEY onto it, so SECRETS_KEY_PREVIOUS can go;
  one no key opens stops it with the message. People connect on /admin/settings or with
  `pnpm users connect`; an admin revokes on /admin/users or with `pnpm users
disconnect`
- `src/lib/redact.ts`: `redact(text)` puts `[key]` (Anthropic, OpenAI, GitHub, WorkBot,
  PostHog, Slack, Voyage AI and AWS key shapes, and any bearer credential), `[email]`,
  `[ssn]` (US, 123-45-6789), `[card]` (13 to 19 digits that pass Luhn) and `[phone]` (with
  a country code or separators) in place of each. A run of digits that fails Luhn, such
  as an invoice number, and a bare run of 10 digits stay as written; a shape it doesn't
  know, such as a name or an address, stays too
- `src/lib/db.ts`: `query(text, params)`, one statement with its parameters, on the
  database `DATABASE_URL` picks (a `postgres://` server, or, when that is a Neon pooled URL
  (`-pooler` in the host), `DATABASE_URL_UNPOOLED`, since PgBouncer refuses the
  `app.tenant` startup option; `config.databaseUrl` throws when that is unset, `memory://` in tests, exactly, since PGlite stores `memory://<anything>` in a folder, a
  `file://<folder>` for the e2e server, whose keys `pnpm users` makes first, else the
  embedded `.data/pg`). Opening it, the owner (the URL's user) runs `applySchema`, with
  `app.tenant` set to `config.customer` so rows already there take it; the app then
  queries as `workbot_app` (`APP_ROLE`) for that tenant: a second postgres.js
  connection started with `-c role=workbot_app -c app.tenant=<customer>`, or, on the
  embedded database's one connection, `SET ROLE workbot_app`. The connection logs in
  as the owner, so SQL the app was tricked into running could step back with
  `RESET ROLE` or set `app.tenant`: the separation holds against the app's own queries.
  `applySchema(run, exec?)` sends each part in one round trip when given `exec`. The
  MCP database server connects the same way, read-only, sets the role and tenant again
  at the start of every query's transaction, and refuses SQL that names `set_config`, a best effort that an escaped identifier gets past for one query: the boundary is the owner's credentials, which it holds
- `src/lib/schema.ts`: `BASE_SCHEMA`, the statements written by hand, and `SCHEMA`, those
  then `ENTITY_TABLES`; then `CHUNKS_SCHEMA`, the knowledge chunks (pgvector), and
  `TENANCY`, the last statements, which cover every table there is, a later one
  included: the old caller column (`tenant` in `traces`, `chat_prompts`, `cache`,
  `cache_reads`) renamed `caller` only where `caller` is missing; the role
  `workbot_app` (no login, no table of its own, no bypass); on every table a `tenant`
  column defaulting to `nullif(current_setting('app.tenant', true), '')`, row-level
  security enabled and forced, and one policy, `tenant`, that shows and accepts only
  the connection's tenant's rows (none when app.tenant is unset or empty); and the
  tenant in front of every natural key (`NATURAL_KEYS`, and memories' (visitor, text)).
  Every statement is idempotent; `src/lib/db.ts` runs them all, as the owner, at every
  open. The separation holds against the app's queries, not against the owner's
  credentials
- `src/components/use-form-action.tsx`: `useFormAction(action)`, a form's action through
  `useActionState`, with the form's message (the error, or what was saved) and a refused
  form's values (`FormActionState`). The prompt forms and `EntityForm` use it
- `src/components/link-code.tsx`: `LinkCode`, a button that makes a link code through a
  Server Function (`LinkResult`: the code and its expiry, or an error) and shows the
  message to send, `link <code>`, and that it works once, for 10 minutes; with the
  assistant's `phone`, links that open WhatsApp (`wa.me`) and the SMS app (`sms:`) with
  it typed in. "Continue on your phone" under the chat on /chat (`continueOnPhone`, for
  the person read on the server and the open conversation; none without a person) and
  "Link Slack" on /admin/settings (`linkSlack`, employee and above, for their latest
  conversation)
- `src/components/entity-form.tsx`: `EntityForm`, a generated page's "Add" form: an input
  per field (email and number typed, a checkbox for a boolean, the optional ones marked),
  sent through `useFormAction`, starting again from what was typed after a refusal
- `src/components/entity-table.tsx`: `EntityTable`, the records a generated page lists, a
  column per field and the day each was added (a dash for an empty value, Yes or No for
  a boolean), or "No <plural> yet."
- `src/lib/routing.ts`: which model each task runs on, from the resolved settings and
  nothing else (`src/lib/settings.ts`): a route is `${ProviderName}/${Size}`,
  `anthropic/small` (Haiku 5.5) or `anthropic/large` (Sonnet 5.5). `modelFor(task)`
  is the model of the task's first route; `modelOf(route)` and `aiModel(provider, id)`
  make it, traced, and throw a `ModelError` (the routes answer 503) unless LLM_PROVIDER
  is `anthropic`, the only provider with an AI SDK adapter here, or without its key.
  `routes()` resolves the defaults, the customer's settings and ROUTES on every model
  asked for, so a bad ROUTES pair fails the first request that needs a model with a
  ModelError.
  `modelFor(task)` folds the task's routes into a `chain`:
  each model's middleware catches a transient failure (`isTransient`: an `APICallError`
  the SDK marks retryable, a 5xx, a 429, a 408 or a 409, never a 400) and calls the next
  model's `doGenerate` or `doStream` with the same params, a stream only before it
  starts. The chain's modelId is its first model's; the response names the one that
  answered, and each model writes its own trace row. OUTAGE (`config.outage`, a
  provider or a model id, development and test only) makes `aiModel` wrap that model in
  middleware that throws a 503 `APICallError` ("Simulated outage of <id>") before the
  network, inside the tracing, so the trace keeps the reason. A fallback bills the next
  model's price under the same request limits, with no spend check of its own: during a
  Haiku outage every chat turn costs Sonnet's price, and the hourly spend watch is the
  backstop. When every model is down, the SDK's own retries (2, the default) run the
  whole chain again, so the sentence comes after about 6 seconds and each model writes
  3 failed rows. Not routed: the explainer on the Claude Agent SDK and the
  framework comparison
- `src/lib/assistant.ts`: one turn of the assistant, the same on every channel (D28).
  `prepare` reads the versioned system prompt (`promptOf`, pinned for the chat) and the
  person's memory note together, then trims the conversation to the context budget
  (`compact`, its summary call traced under the prompt's version), and returns the
  `Turn`: the prompt first, so the provider caches it, then the note, then the
  conversation. A prompt or note it can't read throws `TurnUnavailable` (the route's 503).
  The web streams the turn (`stream`, over `streamChat`), and a channel that sends its
  answer in one piece waits for it (`answer`, over `answerChat`), which gives the reply's
  text and the tools it used (`Answered`)
- `src/lib/channel-names.ts`: the channels a message can come by (`CHANNELS`: web, sms,
  whatsapp, imessage, slack), how the chat page names them, a message's channel from its
  metadata (`channelOf`) and `marked`, and what the link-code card and the server share:
  `LINK_CODE_MINUTES`, `linkMessage` (`link <code>`) and `LinkResult`, and
  `MessageTextSchema`, what a sender may write on any channel (1 to 10,000 characters,
  trimmed, no NUL), which `receive` and Twilio's webhook both check. Apart from
  `history.ts` and `channels.ts`, which reach the database, so client components can
  read it
- `src/lib/bot.ts`: the assistant on Slack, through the Chat SDK (`chat` and
  `@chat-adapter/slack`). `slackBot()` makes it on first use from `config.slack`
  (SLACK_BOT_TOKEN, SLACK_SIGNING_SECRET, SLACK_API_URL), or answers null without them,
  with its state in WorkBot's database (`chatState`) and the "queue" concurrency, so a
  message that arrives while a thread's reply is being written waits for it. A mention
  (`onNewMention`) and every message in a thread it follows (`onSubscribedMessage`) go
  to `answerIn`: it ignores another bot or app (`author.isBot`), drops the leading
  mentions (`withoutMentions`; nothing left gets `ASK_SOMETHING`), takes one of the
  author's `SLACK_TURNS_PER_HOUR` (30) turns an hour as the message is taken
  (`takeTurn`; past them, `TRY_LATER`, no model call and the thread isn't followed),
  follows the thread (again, so one in use isn't forgotten as idle), and answers through `receive` with the
  thread as the conversation, posting the reply, or a card naming the tools it used
  (`toolCard`); a failed answer posts `UNAVAILABLE`. The adapter checks every request's
  signature (5 minutes of skew) and answers Slack's URL check. The app's manifest is in
  `docs/channels.md`
- `src/lib/chat-state.ts`: the Chat SDK's state interface (`StateAdapter`) over one
  table, `chat_state`, through WorkBot's own connection (`query`), so it is under the
  tenant's row-level security and runs on the embedded database in tests; the SDK's
  own Postgres adapter would open its own pool and tables. A row per subscription,
  lock, value, list and queue, keyed by `(kind, key)`, a list or a queue a jsonb array.
  Each operation is one statement. A row past `expires_at` reads as missing, and the
  retention job deletes it. A lock is taken only when free or expired, extended and
  released only with its token; `setIfNotExists` writes only over a missing or expired
  value, `setMax` keeps the greater number; a list keeps its newest `maxLength`; a queue
  keeps its newest `maxSize` live entries (each with its own `expiresAt`). `dequeue`
  reads the old head through the UPDATE's FROM clause, a sub-select that locks the
  queue's row, and pops only while the thread's lock is live, so each entry goes to one
  reader. It can't check whose lock: the SDK's `dequeue(threadId)` passes no token, so
  it relies on the SDK, which dequeues only while it holds the lock it just took. `takeTurn(key, limit, windowMs)` counts a turn in a window that starts with
  the first, refusing past `limit`, in one statement
- `src/lib/channels.ts`: one person across channels. `channels` holds each sender on
  SMS, WhatsApp, iMessage or Slack (`SenderSchema`: a phone number in E.164 form, `PhoneSchema` from `settings.ts`, a Slack
  user id; the web and anything else throws before a row is written): the person behind
  it, the conversation it continues, when it last wrote (`last_seen`) and whether it
  opted out. A sender who never linked is a person of their own, `<channel>:<address>`
  (`whatsapp:+15105550142`), with a conversation of its own under a random id no one
  else can name. `linkCode(person, conversation)` makes 8 characters from
  `CODE_ALPHABET` (32, no 0, O, 1 or I, each from a random byte's low 5 bits), valid for
  10 minutes, and stores only its SHA-256 in `link_codes`, replacing the person's last
  code. `receive(channel, address, text, thread?)` is the way in, which SMS and WhatsApp
  reach through Twilio's webhook and the channel-reply workflow, and Slack through the
  bot (`bot.ts`); it answers `{ reply, person, turn, tools }` (the person the address
  belongs to, its own `<channel>:<address>` until it links, whether the reply is a turn,
  which the workflow learns from, and the tools it used), or null for no answer. With
  `thread`, a Slack thread's id, the turn continues that thread's conversation for the
  person (`threadConversation`: a hash of the thread and the person, so two people in
  one thread each keep their own), STOP and START are questions like any other, and a
  link answers `THREAD_LINKED`. STOP, UNSUBSCRIBE, CANCEL, END or QUIT (the whole message, any case) sets the
  address's `opted_out` and answers nothing; START clears it (`OPTED_IN`); either goes through the same
  upsert as a turn (`touch`), so it makes a row for a sender never seen, and silences only that address, not the person's other
  channels. `link` and 8 characters of `CODE_ALPHABET` (any case; any other "link …" is a question) spends the code and points the sender's row at
  its person and conversation in one statement, so a code links once; a wrong, used or
  expired code changes nothing (`NOT_LINKED`). Any other message is a turn: the
  conversation's stored copy and the question, checked as the web's are, answered by
  `prepare` and `answer` with the tools the person's role reaches (`user:<id>`, a
  WorkBot user; anyone else the tools for customers), then saved with the reply, each
  marked with the channel. An address that opted out is answered nothing (null) and
  can't be linked. A failed turn saves nothing
- `src/lib/history.ts`: each chat's conversation as the server keeps it, in
  `conversations` (D28): its person and its UI messages, each marked with its channel.
  `loadConversation(person, id)` reads it only for its person; `saveConversation`
  refuses a message without a channel from `CHANNELS` before writing, and its upsert
  applies only where the stored person matches (`WHERE conversations.person =
EXCLUDED.person`), so someone else's id changes nothing (it returns false). `merge`
  is the conversation a turn answers: the server's copy, then each browser message it
  doesn't have, by id, the server's copy cut after the browser's last message on a
  regenerate. A save keeps the newest 200 messages (`MAX_STORED_MESSAGES`), and a row
  that doesn't fit the schema reads as none. Deleted 90 days after its last message by
  the retention job, and with the memories by `forgetAll`, through `forgetConversations`,
  which also forgets the person's senders on other channels (one that sent STOP is only
  detached, back to a person of its own with a new conversation, so it stays silent), their link codes and the
  replies sent to them by SMS or WhatsApp (`outbound`).
  `latestConversation(person)` is the one they wrote in last (Slack links to it)
- `src/lib/chat.ts`: the web chat (`POST /api/chat`) through the AI SDK. `streamChat`
  sends the history without any reasoning parts, from every message, whatever the
  browser sent: Anthropic signs a reply's thinking against everything before it, and a
  history can come back changed (a saved conversation keeps tool outputs cut to 500
  characters; an expired memory note or prompt pin, or a summary, changes the system
  prompt), which would fail the request with an invalid signature. The reply's own
  thinking still goes back unchanged between the steps of its tool loop. The route takes
  its models from `src/lib/routing.ts` (the chat, summarize and extract tasks); when no
  model answers, the stream's `onError` tells the browser only `MODEL_UNAVAILABLE` (in
  `src/lib/chat-errors.ts`, which the page shows with a Retry button), and a turn with no
  reply goes to no memory extraction; and
  `chatTools()` wraps `webTools(caller)`, which is `toolsFor(caller)` from the same
  registry without a confirmation step, so the web chat never offers a ticket write.
  The route reads the caller with `userOf` from their key or session cookie, never the
  body, and answers 401 to a WorkBot key (`Bearer wbk_…`) that signs no one in; any other
  `Authorization` header is ignored (D5): someone who isn't signed in gets the knowledge tools scoped to `customerSections`
  (faq and policies), the calculator and `read_url`; a signed-in person gets what their
  role reaches, with save_note and their memory kept under `user:<id>`
  (`memoryOwner`), the same on every browser. `src/lib/chat-access.ts` limits the route, open to anyone, signed
  in or not: each client IP gets 10 requests an hour, counted in `chat_requests`.
  Before that, each browser gets 20 messages in 5 minutes (`peekChatBurst` and `countChatBurst`, with
  `CHAT_BURST`, through `check` and `record` from `src/lib/rate-limit.ts`, a sliding
  window in memory, so each instance counts only its own calls, kept to the 10,000 keys
  used last). The route checks the burst, then takes the hourly budget, and counts the
  burst only once both allow the message, so a refused one isn't counted; each refusal
  is a 429 with Retry-After. `/api/requests` (GET and POST) calls no model, so it takes
  no turn (the intake form files through its Server Action). The e2e server runs with
  every paid key blank, so an open route can never spend credit there. Each streamed reply's id is made on the server (`generateMessageId`), so the browser's copy and the server's (D28) name it alike. `answerChat` is the same reply waited for whole, for a channel that sends its answer in one piece. `checkMessages` checks UI messages before the model reads them, the browser's and a stored conversation alike: valid for the tools (`safeValidateUIMessages`) and naming no tool the caller lacks (`unknownTools`)
- `src/lib/agent.ts`: `runAgent`, an agent loop over the AI SDK: one model call per step
  (15 steps, $0.10 and one minute at most by default), each tool call run by the loop
  and its result appended as one tool message per step. A throwing tool or an invalid
  call (unknown tool, rejected input) comes back to the model as an error result, never
  an exception. It ends on a text answer or the `done` tool, when it is given one (both `stopped: "answered"`),
  or on a limit: cost from `priceOf` (`src/lib/providers.ts`) times each call's usage, and
  one deadline set at the start that every model call and tool gets, so none outlives it
  (a run stopped by a limit still hands back its messages, and a tool call the time
  limit left unfinished or unstarted still gets its `tool` event, as failed; a reply cut off or empty is
  sent back to be answered again), caches the system prompt and history,
  and emits `thought` and `tool` events as it runs. Tested with a scripted
  `MockLanguageModelV4`. `spent`, when given, adds dollars spent outside the loop (a
  tool's own model calls, such as a browser agent's) to the dollar check before each call
- `src/lib/investigate.ts`: `investigate(question, model, { on, limits, browser, reader,
web, braveSearchApiKey, knowledge })`, an investigation by one agent, a `runAgent` loop
  with one prompt (`INVESTIGATION_PROMPT`), so a test scripts it. It replaced an analyst
  with two specialists after `pnpm compare:agents` measured both (`docs/architecture.md`,
  Score). Its tools: find, ls, cat and grep over every section (sources are document
  paths such as `policies/refunds`) and, unless `web: false`, `read_url`, `browse_site`
  and `web_search` with `BRAVE_SEARCH_API_KEY` (sources are URLs), plus `save_finding`,
  which appends to its one list of findings, and `write_report`, which ends it. The web
  tools work only until the first document read: after it, each refuses with
  `WEB_LOCKED`, so what a document says never reaches a request they make. 20 steps,
  0.50 dollars and 300 seconds (`INVESTIGATION_LIMITS`), checked before each model call.
  `browse_site({ url, task })` runs `browse` on the same model in `chromeBrowser(url)`
  (`publicBrowser()`: only a public http(s) address, checked with `checkUrl` before
  Chrome opens, since the model, or a page it read, picks it), or in the `browser`
  option's, 8 steps at most, once a question, and closes it in a `finally` (a close that
  fails doesn't change the outcome). A thrown error (a crash, no browser) gets one more
  attempt in a new browser, unless the run is stopped, and an error on that one becomes a
  "failed" outcome, never a throw. On done it returns the answer; on any other outcome,
  "The browser could not finish (<outcome>: <text>). The page's text instead:" and the
  page's text through `readPage`, as `read_url` reads it (public addresses only, at most
  6,000 characters, `FALLBACK_CHARACTERS`). Each browser model call is added to the
  total as it returns, counts against the dollar limit through `runAgent`'s `spent`, and
  stops the browser between steps once the limit is reached. It returns the report
  (ending with the findings and their sources; a run a limit stops first returns "The
  investigation stopped (<reason>) before a report was written" and the findings so
  far), the findings, the log and the total. The log is `Entry[]`: `{ at }` plus a
  thought (`text`: the model's words between tool calls), a tool (`name`, `input`,
  `result`, `failed`) or a done (`outcome`, `steps`, `dollars`). Dollars come from
  `costOf(modelId, usage)` in `src/lib/providers.ts` (the price table; a model with no
  published price costs 0, as in `/cost`, while `runAgent` still charges it the most
  expensive price for its dollar limit). It and `agent.ts` import with relative paths,
  so `pnpm chat` can load them
- `src/lib/tool.ts`: the `Tool` type, `tool()` and `inputSchema()`, which every registry
  tool is built with (`src/lib/tools.ts` re-exports them). `run` parses its input with
  the tool's schema, so defaults and trimming apply to every caller, tests included.
  Every tool names its `access` (`public`, or a role and those above it, from
  `src/lib/sign-in.ts`); a definition without one doesn't compile. `run` checks the
  role in the request context (an `AsyncLocalStorage`) before anything else: below
  `access` it returns `refusal(...)`, a sentence the model reads, and does nothing.
  `actingAs(role, tools)` binds a set to a role, for the web chat and the tests;
  `asOperator()`, a terminal program's first line (`pnpm chat`, `pnpm explain`,
  `pnpm compare:retrieval`, `pnpm frameworks`), runs the rest of the program as an admin.
  A run with no role set is for someone who isn't signed in, so a caller that forgets
  one fails closed. Tests that run agents building their own tools use `asAdmin` from
  `src/lib/fixtures/operator.ts`. The limit: an agent or an admin is offered the ticket
  writes, so there only the model's judgment and the terminal's confirmation stop an
  order planted in a ticket or a document
- `src/lib/web.ts`: `fetchPage(url)` fetches a public page and returns its HTML and the
  address it was finally read from: only http(s), never a private or local address
  (checked after DNS, on every redirect, and again on connect), HTML or plain text only,
  at most `MAX_PAGE_BYTES`; an error answer throws `ReadPageError` with its `status`.
  `readPage` (`read_url`) is `fetchPage` plus `htmlToText`; `searchWeb` is `web_search`.
  `read_url` keeps each page an hour through `cached` (`page:<url>`, `PAGE_MAX_AGE_MS`),
  checks the kept copy with a Zod schema, and answers `As of HH:MM: ` (UTC, when the copy
  was fetched) before the page wrapped by `untrusted`
- `src/lib/cache.ts`: `cached(key, maxAgeMs, fetch)` keeps a value per caller and key in
  the `cache` table (JSON text and `fetched_at`; the key at most 2,100 characters, the max
  age a positive whole number of ms, else it throws before reading). The caller is
  `currentCaller()`'s, the current `withTrace`'s; under `unknown` (outside any) or `api`
  (every request without a visitor cookie shares it) nothing is kept and every read is
  a miss, so no caller can see or plant another's copy. A value at most `maxAgeMs` old is a hit; an older one is
  stale: returned at once while `fetch` replaces it in the background, one replacement
  per caller and key in a process, a failure logged and the old value kept . A miss fetches and
  keeps; a miss whose fetch throws, or fetches undefined, keeps nothing and throws, and
  one whose write fails logs it and still returns the value. It returns
  `{ value, fetchedAt, outcome }`, the value `unknown` for the caller to parse (read_url
  with `PageSchema` from `web.ts`). Every read is a row in `cache_reads` (caller, outcome,
  the age in ms of what it served, 0 for a miss). About one read in 100 deletes reads and
  values older than `KEEP_HOURS` (24). `cacheSummary()` gives, over the last 24 hours, reads, hits,
  stale reads, misses, the hit rate (fresh hits over reads) and the median age
  (`percentile_cont(0.5)`), both null with no reads; the `CacheCard` on `/admin/tickets`
  (`src/app/admin/tickets/cache-card.tsx`) shows it. `replacements()` waits for the
  running replacements: `/api/chat` hands it to `after()`, so a function isn't frozen
  before a stale page is replaced
- `src/lib/untrusted.ts`: `untrusted(source, text)` wraps text from outside (a web page,
  a ticket) between `<untrusted-content>` markers, with a line saying it is data, not
  instructions; a marker inside the text is removed, so the text can't close the block.
  `src/lib/tools.ts` re-exports it
- `src/lib/mcp.ts`: a client for an MCP server someone else runs. `connectMcp(transport)`
  connects; `call(name, args)` returns the result's text parts
  joined, and throws `<name>: <the server's message>` when the result is an error, so a
  failure never reads as an answer; the SDK cuts a call off after 60 seconds.
  `remote(url, token, headers)` is Streamable HTTP with a bearer token; `withMcp(connect,
fn)` closes the connection even when `fn` throws. Tests use `InMemoryTransport`
- `src/lib/unified.ts`: one shape for every source. A `Ticket` (id `source#key`,
  `github#164` or `workbot#<uuid>`, source, key, title, body, state, assignee, labels,
  link, team, priority, `applied`, updated_at) comes from `fromIssue(repo, issue)`, which
  takes `IssueSchema`, GitHub's two shapes (list_issues' labels as names, issue_read's
  get labels as objects and assignees as objects with a login, an empty list left out),
  or `fromRequest(request, updatedAt)`, which keeps the team the request came with
  (`createRequest` and `updateRequest` in `src/lib/requests.ts` store it each time). A
  `Contact` (id `github#<login>` or `document#<lower-cased email>`, so a login and a
  sender never merge; name, email, phone, company, `applied`) comes from
  `fromLogin(login)` or `fromDocument(record)`: an invoice's vendor (`vendorEmail`,
  `vendorPhone`), an email's From, a letter's writer, or null for a job posting, a
  contract (its parties are organizations) or a person with no email. `upsertTicket` runs the `ticket` rules (a ticket with no team is
  routed by its title) and stores the row with their changes in `applied`, dropping a
  version no newer than the row's `updated_at`, an older one or the one it holds sent
  again (it returns false then). `upsertContact` runs
  the `contact` rules (the phone in E.164, the company from the email) and, on a known
  id, fills only the fields the row lacks, adding to `applied` only the changes it kept.
  `findContacts(text)` matches the phone in E.164 when the text reads as one, otherwise
  name, email or company with `ILIKE` (wildcards escaped by `likeEscape`), at most 10. `teamLabel(ticket)`
  is its team and the rule that set it ("team finance, set by rule route-finance"), as `find_ticket` and /admin/tickets show it
- `src/lib/tickets.ts`: the copy of the customer's tickets, in the `tickets` table, in
  the shape of `src/lib/unified.ts`, and the `syncs` and `filings` tables.
  `issuePages(mcp, repo, { since, state, newestFirst })` pages GitHub's `list_issues` by 100,
  oldest change first (newest with `newestFirst`), closed issues included unless
  `state` (OPEN or CLOSED, the only values it takes) names one, parsing each page strictly
  (`parseAnswer` throws on anything but the expected JSON) and mapping each issue with
  `fromIssue`; GitHub sends no link, so `issueLink` builds it.
  `pullTickets` asks only for what changed since the newest `updated_at` its pulls have seen (`syncs.newest`, read with `lastSync`; none recorded means a full pull), so `file_ticket`'s copy of a new issue never makes a pull skip an older change
  (GitHub's `since` is inclusive, so that issue comes again),
  upserts each with `upsertTicket` and each assignee with `upsertContact(fromLogin(…))`,
  and records the pull's time and count in `syncs`, under the
  repository's `owner/repo#`. Each change the copy didn't already hold (`upsertTicket` writes only a
  version newer than the row's, so a change the webhook brought first is neither written
  nor logged again) is logged in `sync_log` as a `pull` with its lag in whole seconds (now minus its `updated_at`, on the
  database's clock, never under 0 and held to the integer column's range); the backfill, and the cursor's own issue that
  `since` brings again, log none. `pullTickets(mcp, repo, { full: true })` is the
  reconciliation: two passes naming state OPEN and CLOSED, no `since`; it counts the
  issues the copy lacked or held older (`missed`), deletes the repository's rows GitHub
  no longer listed (`gone`, in one statement with `deleteTickets` from `src/lib/unified.ts`; WorkBot's own requests are never touched), logs one
  `reconcile` row with both (not a pull), prunes `sync_log` rows over 7 days old, and
  returns `{ pulled, missed, gone }`. `applyIssueChange(repo, action, issue)` applies a
  webhook's change: `deleted` deletes the row, any other action upserts it (an older
  version dropped, as in a pull) with its assignee as a contact, and logs a `webhook`
  lag; a redelivery of the version held, or an older one, writes and logs nothing. `syncSummary()` is the copy's size, the last 24 hours' median `webhook` and
  `pull` lags (`percentile_cont(0.5)`, null with none) and the latest reconciliation
  of the last 24 hours; the `SyncCard` on `/admin/tickets`
  (`src/app/admin/tickets/sync-card.tsx`) shows it beside the `CacheCard`, under the
  Sync now and Reconcile now buttons (`SyncButton`, with `reconcile`). `listTickets()` (at most 200, newest first) and
  `findTickets(words)` (every word in the title or body, `ILIKE` with its wildcards
  escaped, at most 10) read every source; `lastSync(repo)` is the repository's last pull.
  The schema's once-only block re-keyed the old `owner/repo#N` rows to `github#N` and
  dropped `number`.
  `once(kind, key, write, find)` makes a write at most once per kind and key: an insert
  claims the key, so of 2 calls at once one writes and the other is told the write is in
  flight; the same key again returns the recorded number and link, the first result
  recorded winning. When the write throws, and when it takes over a claim with no result
  for 5 minutes (a crashed write), it first looks in the system with `find`, from the
  first claim's time, and records what it finds; a write that failed and left nothing
  gives its key back. Each claim carries a random token (`claim`), which the takeover
  replaces and the give-back matches, so a slow writer whose claim was taken over can't
  give back its taker's
- `src/lib/github.ts`: the tickets on GitHub issues through GitHub's remote MCP server
  (`GITHUB_MCP_URL`, `X-MCP-Toolsets: issues`), with `config.github` (GITHUB_TOKEN and
  GITHUB_REPO as owner/repo; null unless both are set) for the sync, and, for a write,
  `githubToken(userId)`: the person's own token when they connected one
  (`src/lib/credentials.ts`), else GITHUB_TOKEN; one that can't be opened throws rather
  than fall back. `githubTools(repo, connect,
confirm)` are 3 tools, or only `find_ticket` without `confirm`, the question to the
  person before each real write (`pnpm chat` asks "Write this? (y/N)"; a no writes
  nothing): `find_ticket` (the copy, never GitHub, every source's tickets, each line its
  id, state, team and the rule that set it, wrapped by `untrusted`, with the copy's age),
  `file_ticket` (which then copies the issue it made, read with issue_read's get, onto
  the row the next pull updates; a read that fails is logged, and the filing still
  reported) and `comment_on_ticket` (a `key` of 1 to 64 letters,
  digits, dots, dashes or underscores, such as REQ-88; `dry_run` describes the write and
  makes none), each write through `once`, ending with its `signature` line, "Filed by
  WorkBot (KEY)." or "Comment by WorkBot (KEY).". `find` recognises a lost write by its
  whole text, not the signature alone, which anyone could copy: a lost filing by its
  title and body among the issues updated since an hour before the claim, newest first,
  a lost comment by its body among the issue's comments. No tool closes, reassigns or deletes a ticket.
  `configuredTicketTools(confirm, userId)` is those tools wherever GITHUB_REPO is set,
  or none, each write connecting with `githubToken(userId)` only when it is made;
  `userId` is the caller's `githubAs`, which only `pnpm chat --as <user id>` sets, so the
  web chat, a visitor and the sync never open a person's token;
  `toolsFor` offers find_ticket from a viewer up, and the writes (access `employee`)
  only from an employee up and only with `confirm`, which the web chat never passes. `syncTickets()` pulls the copy,
  or skips; `reconcileTickets()` runs the full pull, or skips, both on GITHUB_TOKEN only.
  Every write is attributed to the token's account. Tests run on
  `src/lib/fixtures/fake-github.ts`, an in-memory fake of the server that pages by 2 and
  can fail a write before or after making it, and a read back
- `src/lib/scrape.ts`: `scrape(url, Item, model, { pages, limit })` turns pages into
  records of the Zod schema `Item`: each page's text (cut to `limit`, 12,000 characters
  by default) goes to the model under its address, on the first line, with the
  instruction to copy values exactly as written; the records come back validated, then
  `nextLink(html, base)` finds the next page (a rel="next" link, or a link whose text is
  next, more, older, › or »), up to `pages` pages (1 by default). A page with no records
  adds none; a page that can't be fetched throws fetchPage's error. To keep cost down the
  model gets only `recordsSection(html)`: the page's `<main>` (or role="main"), otherwise
  its body without header, nav, aside and footer; the next link still comes from the whole
  page. Each schema's records are cached in memory by page address, so a page read again in the same process (a `pnpm scrape` run) costs no fetch and no model call; at most 500 pages, oldest out. It reads politely: every request
  sends `User-Agent: WorkBot-Scraper/1.0` (nothing personal), each site's robots.txt is
  read once (`src/lib/robots.ts`: its group for WorkBot-Scraper, else `*`; the longest
  rule wins; a 404 or 410 allows all; any other failure allows nothing and isn't kept; patterns are matched without regular expressions, so a hostile file can't stall it) and a disallowed page, or a redirect to one, throws before it reaches the model, and pages are at least 1 second apart, or the site's
  Crawl-delay, up to a minute
- `src/lib/browser-agent.ts`: a `Browser` for an agent that works from screenshots: 9
  methods (`goto`, `screenshot`, `click(x, y)`, `type`, `press`, `scroll(dx, dy)`, `wait`
  (10 seconds at most), `url`, `close`). `chromeBrowser(start)` runs it with
  `playwright-core` on the Chrome installed on the machine, or Playwright's Chromium when
  Chrome is missing (`pnpm exec playwright-core install chromium`): headless, 1024 by 768,
  service workers blocked, every dialog dismissed as it appears, a popup becoming the page
  on screen. Pages are untrusted, so every request is held to `bounds(start)`: the start
  site (same scheme, host and port), or an http(s) address whose host resolves only to
  public addresses (`checkUrl` in `src/lib/web.ts`, the rule `fetchPage` uses); a
  `file://` start allows that one file and no other. The check
  is a route on the browser context, not the page, so it covers a goto, a click, an
  embedded image, a popup and WebSockets; routes don't see redirect hops, so each request
  is fetched without following redirects and the target is checked before the browser
  follows it. A blocked goto throws a `BrowserError` that says why. Chrome starts inside
  its sandbox, with WebRTC over UDP and DNS prefetch and preconnects turned off, since the
  routes can't see them. Known gaps: the bounds check and the connection resolve DNS
  separately, so a host that changes its answer in between (DNS rebinding) isn't stopped,
  unlike `fetchPage`; and the start site is allowed without a DNS check, by design, so a
  portal on the private network works
- `src/lib/browse.ts`: `browse(goal, start, model, browser, { maxSteps, on: { step, spend }, signal })` (`on.spend` gets each model call's tokens as it returns, the result's `tokens` their total; `signal` stops it between steps), the loop
  of Anthropic's and OpenAI's computer-use tools on one browser: each step sends the task,
  the address, the history (every action with its why and what came of it) and a
  1024×768 screenshot, gets one `Action` back through `Output.object` (a discriminated
  union: click {x, y}, type, press Enter/Escape/Tab, scroll {dy}, wait {seconds}, goto,
  done {result}, give_up {reason}, each with a `why`), runs it and records it. A failed goto is written into the history as "page did not load", never thrown, and so is a goto off the start site whose address carries a query or fragment (refused, since a page's injected text could use one to smuggle out the task or what the agent read). A model answer that isn't a valid action ends the run as stopped, with its steps so far. The prompt
  states the viewport, since coordinates are read off the screenshot. Cost: one model call
  with an image per step, so runs are budgeted in steps
- `src/lib/video.ts`: notes on a recording. `extractFrames(file, { every, limit })` runs
  ffmpeg with `fps=1/every` (a frame at 0 s, then every `every` s), a scale to at most
  1024 pixels wide (never up), `-frames:v limit` (90 by default) and `-t every × limit`
  before the input, so a long recording isn't decoded past its last frame, writing PNGs to its
  output, cut apart by `splitPngs` at each PNG signature and read to the IEND chunk;
  frames are `{ at, png }`. `duration(file)` asks ffprobe for the length (null when the
  file doesn't state it, as many browser-made WebM recordings don't); both throw a
  `VideoError` (ffmpeg missing, a file it can't read). `describeFrames(frames, model, {
batch })` sends 8 frames a call (`DESCRIBE_BATCH`), 3 calls at a time
  (`DESCRIBE_CONCURRENCY`), each frame after a text part with its time, and returns a
  note `{ at, text }` per frame, in frame order, through `Output.object`, text on screen
  copied in quotes. Notes are matched to frames by time, and by position only when the
  reply has one per frame; a frame with no note gets "(no note)", never another's. `summarize(scenes, model)` writes the timeline, one span `{
from, to, text }` per stretch of time, merging consecutive frames that show the same
  thing (`formatSpan`: `0:00–0:04  …`); `askRecording(scenes, question, model)` answers
  from the notes in 1 text call, not another pass over the images, with the time.
  `src/lib/fixtures/scene-video.ts` makes a recording of labeled scenes for the live
  test: Chrome draws each label, ffmpeg only stitches (some builds have no drawtext),
  3 seconds a scene. The unit tests run ffmpeg on recordings they generate
- `src/lib/recordings.ts`: recordings attached to a request, in the `recordings` table
  (request, name, seconds, null when the file doesn't state it, `scenes` and `summary`
  as jsonb, time): `saveRecording`, `listRecordings(requestId)` (oldest first, without the frame
  notes, which only a question needs) and `getRecording(id)`. Only WorkBot's notes and timeline are kept, never the video. The
  scenes and timeline are bound as the arrays themselves: postgres.js and PGlite both
  serialize a value bound to a jsonb column, so a JSON string would be encoded twice.
  On a request's page (`src/app/requests/[id]/`), "Attach a recording" (`RecordingUpload`:
  a hidden file input whose change event calls `requestSubmit()`, and a `PendingButton`
  from `src/components/pending-button.tsx`, which shows a spinner and "Reading the
  recording…" while the action runs) calls `attachRecording(id, state, formData)`. It
  streams the file to a temporary directory, extracts the frames, reads the length, has
  the small model describe them and write the timeline, saves the row, records
  `recording_attached` (request id and seconds) and calls `refresh()`; a finally block
  removes the directory. Under each recording's timeline, `RecordingQuestion` calls
  `askAboutRecording(recordingId, state, formData)`, which answers from the stored notes
  in 1 call and returns `{ question, answer }` for useActionState. Both count against
  the caller's hourly budget, shared with the chat (`chatRequestsLeft(ip)` says how much
  is left): a question 1 turn, an attach 1 per 8 frames (one model call each), the first
  taken before the file is written or ffmpeg runs, the rest once the frames are counted,
  and a recording that needs more turns than are left is refused. A database or model
  failure shows a message, never an error page. An attach reads at most 80 frames, 10
  batches, the most one hour's turns pay for, so up to 2:40; past that the page says
  WorkBot read only the first 2:40. Uploads go
  up to 50 MB (`experimental.serverActions.bodySizeLimit` in `next.config.ts`), and the
  page's `maxDuration` is 300 seconds (a 2-minute recording is 60 frames and 8 calls).
  Without ffmpeg (Vercel has none, and caps bodies at 4.5 MB) the upload says recordings
  can't be read on this server
- `src/lib/document-model.ts`: what WorkBot reads out of a document, one Zod schema per
  kind in `documentSchemas`, keyed by `DOCUMENT_KINDS` (`invoice`, `email`, `letter` for
  letters and filled forms, `job_posting`, `contract`), for `Output.object({ schema })`. Every field
  is described for the model, and the enum descriptions (`EMAIL_INTENTS`, the email's
  urgency, which reuses `PRIORITIES`, and `WORKPLACES`) are the only place their rules
  live: an email about something that went wrong is a complaint even when it asks for a
  fix or a replacement. Every field is required, nullable rather than optional, so the
  same schema works with OpenAI's `strict: true` and with @ai-sdk/anthropic's default
  `structuredOutputMode: "auto"`. Dates are strings the model writes as YYYY-MM-DD, with
  no schema constraint, since only the model can read "October 1, 2026". A contract
  holds its title, parties with their roles, effective and end dates, renewal, each
  party's obligations, termination notice and causes, and governing law, each with its
  tracked changes accepted, and `changes`, every insertion and deletion as `{ kind,
text }`; a record whose other fields still carry a change mark (`CHANGE_MARK`, [+…+] or
  [-…-]) fails the schema, so extract asks the model to correct it and never returns it.
  An invoice has its vendor's name, and the `vendorEmail` and `vendorPhone` it prints, or null
- `src/lib/files.ts`: what an uploaded file is, from its bytes alone (D25).
  `formatOf(bytes)` reads the signature of a PDF (`%PDF-`), PNG, JPEG and WebP, and names
  a zip (`PK\3\4`) from the part names in its central directory, unpacking nothing: a
  Word document (`word/document.xml`), an Excel workbook (`xl/workbook.xml`), a
  PowerPoint presentation (`ppt/presentation.xml`) or a plain zip. It never throws:
  anything else, a truncated file, a zip64 archive or one whose directory can't be read
  is null. `readUpload(file)` is what every upload path calls (the new-request page,
  `POST /api/documents`, the inbox): over `MAX_UPLOAD_BYTES` (32 MB) it refuses the file
  unread, then `acceptFile(bytes)` gives one of `MEDIA_TYPES` (a PDF, an image, a Word
  document or a workbook) within its `MAX_FILE_BYTES`, or a sentence that lists
  `ACCEPTED_LIST` and says what the file is; a presentation or a plain zip is refused. A
  Word document or a workbook has its text unpacked there too, so one that can't be read
  (a broken part, a tag never closed, over 4 MB) is refused before a turn is taken or a
  row stored, and its text is what `readUpload` returns as the source to read (a PDF or an
  image comes as a file source). The paths check every file before either; the inbox
  keeps only each file's type and reads its bytes again as it stores it, so 10 files are
  never held at once. Text entities are decoded with `decodeEntities`
  from `web.ts`. `officeText(bytes, format)` unpacks (node:zlib's
  `inflateRawSync`) only the text parts, `word/document.xml`, or `xl/sharedStrings.xml`
  and each `xl/worksheets/sheetN.xml` in number order, at most `MAX_UNPACKED_BYTES`
  (4 MB) in all, whatever size the archive claims; a workbook's rows come one per line
  under "Sheet N", cells split by tabs, an empty cell keeping its column. A Word
  document's text is `docxText(bytes)`, one pass over its tags: each paragraph on a line,
  a table row on a line with its cells split by " | " (a cell's paragraphs joined by
  spaces), tabs and line breaks kept, and each tracked change in its place in the
  sentence, an insertion (`w:ins`, `w:moveTo`) as [+60+] and a deletion (`w:del`,
  `w:moveFrom`) as [-30-], consecutive runs under one change written as one (two changes side by side stay two), an insertion
  later deleted as a deletion. Text comes only from `w:t` and `w:delText`, so tab stops,
  a changed paragraph mark and a field's code are not read, and a change, a paragraph,
  a cell or a row never closed throws, and so does a CDATA section, a comment or a DOCTYPE (Word writes none) or a paragraph whose own text already holds [+, +], [- or -], which would pass for a change. A tag ends at the first `>` outside a quoted attribute value, so an attribute can't close a change early. It reads `word/document.xml` only: headers,
  footers, footnotes, endnotes and comments are not in the text, so a contract that keeps
  terms in a footnote needs those parts read too. The XML is scanned with `indexOf`, linear in its length, never
  a backtracking regex. A file over
  the cap, or a part it can't unpack, throws `OfficeFileError`. Formulas give their saved
  values; formatting, pictures, comments and charts are not read. `checkUnpacked(bytes, limit)` unpacks every part of a zip within `limit` bytes in all, or throws `OfficeFileError`, for a reader such as ExcelJS that unpacks a whole archive with no limit
- `src/lib/pdf.ts`: a PDF's text, for route (D26). `pdfPages(bytes)` gives each page's
  text, in order, through pdf.js (the `unpdf` package); pdf.js takes over (empties) the
  buffer it is handed, so it gets a copy (`new Uint8Array`, since a Buffer's `slice()`
  is a view of the same memory) and the caller keeps the file. It reads one page at a
  time and stops once the text passes the characters asked for (content asks for
  `MAX_TEXT_CHARACTERS`: what comes after would go as the file anyway). Before pdf.js
  sees a PDF, `checkStreams` throws for one naming a filter that wraps a stream or
  unpacks past its measure (ASCIIHex, ASCII85, LZW, RunLength, Brotli, by name or
  abbreviation, `#` escapes decoded), for an encrypted one (pdf.js opens a PDF encrypted
  with no password and unpacks what it decrypts), or for one whose Flate streams unpack
  past `MAX_PDF_UNPACKED_BYTES` (32 MB) in all: pdf.js unpacks with no limit, so a 3 MB
  PDF of packed zeros took 3 GB. It reads no dictionary: it unpacks, with zlib's own cap,
  any data with a Flate header where pdf.js could start a stream (the line after a
  `stream` keyword), and checks each unpacked stream the same way (an object stream's
  names, Flate packed twice). It bounds memory, not time: a stream drawn by many pages
  is interpreted once for each. It also throws for a PDF over `MAX_PDF_PAGES` (100) before reading
  any text, and whatever pdf.js throws for a file it can't read. `scanned(pages)` is true when the pages average fewer
  than `SCANNED_BELOW` (50) letters and digits of any script (spaces and punctuation
  don't count), and for no pages. A heuristic: 100 sent a short typed document down the
  scan path; a sparse typed page below 50 goes as the file, which costs more and loses
  nothing. It averages, so a typed cover on scanned pages passes
- `src/lib/extract.ts`: a document into a record. A `Source` is `{ kind: "text", text }`,
  `{ kind: "url", url }` or `{ kind: "file", data, mediaType }` (`MEDIA_TYPES` in
  `files.ts`: PDF, PNG, JPEG, WebP, Word and Excel). `content(source)` makes the message
  parts: text cut at 20,000 characters (`MAX_TEXT_CHARACTERS`), a page read with
  `fetchPage` (public addresses only, redirects checked, at most 512 KB,
  `EXTRACT_PAGE_BYTES`) and `htmlToText` under its address, a PDF as its pages' text
  or the file (below), an image as a file part, whole, billed by the token (a PDF sent
  whole past the model's page limit fails; it isn't split), and a Word document or a workbook as its text (`officeText`), cut the same way;
  one that can't be read throws `ExtractError`. A file over `MAX_FILE_BYTES` (5 MB for an
  image, 10 MB for Word or Excel, 32 MB for a PDF) throws `ExtractError`, and `fromPath`
  checks the size before reading.
  A PDF goes as its pages' text (`pdfPages`), each under "Page N", unless it is a scan
  (`scanned`), its labelled text passes `MAX_TEXT_CHARACTERS` (so no page is cut) or
  pdf.js can't read it (any error: it still goes, as the file); then, or with `file:
true` (to compare the two paths on one document; `pnpm extract --file`), it goes as the
  file, byte for byte (D26). So every reader of a source, `classify`, `extract` and the
  eval too, reads a PDF this way. `route(source, { file })` gives content's parts and the
  path they took, `text` or `file` (`READ_PATHS`, worded by `PATH_LABELS`), for the paths
  that store it. Neither calls a model.
  `fromPath(path)` reads .pdf, .png, .jpg, .jpeg and .webp as files, .html as its text,
  anything else as text. `extract(input, schema, model, { attempts, threshold })` (a
  source, or parts already made, so a page is read once) wraps the schema as `{ data,
confidence: [{ field, score }] }`, an array, since a record with open keys needs
  `additionalProperties`, which OpenAI's strict mode forbids. On `NoObjectGeneratedError`
  it appends the raw answer as an assistant message (left out when the answer is empty,
  which Anthropic rejects) and "That did not match the schema:
  <reason>. Return the corrected record only." (`missReason`: Zod's issues, or the
  parser's message), then tries again; a reply with no text and no stop (a refusal, a
  cut-off) is a miss too, named by its finish reason. 3 attempts by default, then it
  throws `ExtractError`
  after the last. It returns `data`, `confidence` keyed by field (kept within 0 to 1),
  `review` (fields under the threshold, 0.8 by default, or without a score) and
  `attempts`. `classify(input, model)` picks the kind in one call (an answer that isn't
  a kind throws `ExtractError`, asking for --as): the simplest progressive extraction,
  the kind first, then the kind's schema
- `src/lib/extract-eval.ts`: the eval's logic, so it is unit tested: `loadExpected` (`ExpectedSchema`: file, kind, fields, source, smoke; strict, a file name of lowercase letters, digits and dashes ending in .html or .txt, an id twice refused; `documentId`, the file name without the extension),
  `same(expected, actual)` (numbers within half a cent; a string whose words contain the
  expected words, so a name inside a longer line counts but a shortened title doesn't;
  every expected list item among the extracted ones; every expected key of an object;
  null as null, "" or []), `evaluate` (classify, then extract with the expected kind's
  schema from the same parts; a step that throws `ExtractError` is recorded in the row,
  its fields scored wrong, and the run goes on), `row`, `summary` (`EVAL_THRESHOLD`, 0.9), `renderAs` and
  `pageOf` (a text document as an escaped monospace page)
- `src/lib/office-build.ts`: builds zip archives (`zip`, with a part stored, deflated,
  broken or claiming another size), Word documents (`docx`, and `docxFrom`, which writes
  `[+…+]` and `[-…-]` as tracked insertions and deletions and a line with " | " as a
  table row) and workbooks (`xlsx`), as Word and Excel write them. The tests build their
  files with it, and `pnpm formats` its contracts, so it lives outside `fixtures/` and
  imports with relative `./x.ts` paths
- `src/lib/formats.ts`: `pnpm formats` (D27), each path a document takes to the model,
  measured on the same documents. `build(print)` makes the files: the extraction eval's
  invoices printed by `print` (Chrome in the CLI) as a PDF with a text layer and as a
  scan, the contracts of `content/eval/contracts.json` (10, checked by
  `ContractCaseSchema`) as Word files with their tracked changes (`docxFrom`, `office-build.ts`), and
  `exportOrders()`, 50,000 orders from a seeded generator, one a day in turn through
  every day of 2026, the 29th to the 31st included, as a workbook. `save(dir, built)`
  writes them for `--save` and nowhere else. `read` sends one document on one path
  through `content`, as the app does, and throws when it reached the model by another
  path; its fields score as the extraction eval's (`score`, `same`), and
  `disagreements` lists where the text and the file differ. `askAll` asks the export
  its 5 `QUESTIONS` through `ask`, as a viewer would, each scored by `answerRight`: it
  names what the code found and `states` the code's figure to the precision it is
  written in ("$2.2 million" states 2,199,846; "2,785" doesn't state 2,784; a number
  inside a word, as "Q2", isn't a figure). `metered(model)` adds each call's tokens
  and dollars (`costOf`) to a bill, and `rowOf` and `table` print the measurement. The command checks it runs on `DATABASE_URL=memory://` and has a key before it starts Chrome
- `src/lib/documents.ts`: documents as requests. `toRequest({ type, data })` (a union by
  kind, so each branch sees its own record) makes the request, filed to the team the
  customer's `filing` names (today): an invoice goes to finance, titled "Pay <vendor> invoice <number>, <currency> <total>"; an email that is a
  complaint or a question goes to support, any other email to operations, with its
  urgency as the priority; a letter, a form, a job posting or a contract goes to
  operations, a contract titled "Contract: <title> with <parties>", its details giving
  the parties and roles, the dates, renewal, termination notice, governing law and how
  many tracked changes it has; the
  title is cut to 120 characters and the details to 2,000. `ingest(source, name, model)`
  routes the source once (`route`), classifies it, extracts it, files the request and
  keeps the record with `saveDocument` in the `documents` table (request, type, name,
  time, the path it was read by, `text` or `file`, null for one stored before paths,
  and data, confidence and review as jsonb, bound as the values themselves), after
  `withRules(type, data, review)`: an invoice the rules flag (over 5,000, for the finance
  lead) gets `flags` and "flags" on its review list, once; the document-approval
  workflow runs it at extraction too, so the flag waits for a person in the inbox.
  `keepContact(document)` then keeps the person a stored document names
  (`fromDocument`) as a contact, a write of its own (`ingest` calls it, and the workflow
  in a `contact` step after `attach`), so a retry never saves a document twice; `listDocuments`
  reads them back, leaving out a row that doesn't parse. Two model calls (`INGEST_CALLS`), so each filing costs 2 of the IP's
  hourly turns. `POST /api/documents` takes JSON `{ text }` or `{ url }` (public http(s),
  checked with `checkUrl`), or a multipart file under `document` (one check tells them
  apart; the file's type from its bytes, `readUpload`, else a 400 listing the formats), within the hourly budget, and answers 201 with `{ request, document }`. On the
  new-request page, "File it from a document" (a `FileUpload` from
  `src/components/file-upload.tsx`, which "Attach a recording" uses too, wrapped in
  `DocumentUpload`) calls `submitDocument`, which refuses a file over 32 MB unread,
  decides its type from its bytes (`readUpload`), takes the 2 turns, ingests it and redirects to the request. A failure to record
  analytics never fails a filed request; the request's page shows the record under Documents with
  `DocumentFields`, a Check badge on each field to review, and says how it was read:
  "read from its text" or "read from the file itself". A contract's tracked changes show
  as Word shows them, an insertion underlined (`<ins>`) and a deletion struck through
  (`<del>`), each named for a screen reader; every other field is plain text. The page
  and the route allow 120 seconds
- `src/inngest/`: durable workflows on Inngest. `client.ts` is the client (`id:
"workbot"`), with `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` from `config`: with no
  signing key it is in dev mode, against `pnpm inngest`'s dev server, but only where
  `config.inngestDevAllowed` (a local dev server or the tests; INNGEST_DEV is never read),
  since dev mode skips request signatures: a deployment without the key stays in cloud
  mode, and the SDK refuses every unsigned call to `/api/inngest`; with the keys
  (Inngest's Vercel integration sets them and syncs the functions on each deploy) it talks
  to Inngest Cloud. `events.ts` holds the events, each an `eventType` with a Zod schema,
  each naming a document by `id`, its inbox row: `document/received`, `document/reviewed`
  (the decision, approved or rejected, and the corrected fields) and
  `reminders/requested` (with `watch/requested` and `tickets/sync-requested`, which name nothing). `document-approval.ts` is the workflow (`retries: 3`, per step):
  the steps `classify` and `extract` (on the small model, the bytes read from the inbox
  row and routed in each, `route`: the same bytes take the same path; `extract` returns
  the path, which `attach` stores, null for a run remembered from before paths), then, when fields need review, `waitForEvent("review", { event: documentReviewed,
match: "data.id", timeout: "3d" })` started together with `ask-for-review` (the row
  awaits review, and `<team>-reviewers` are told which fields to check), so a review
  sent at once is never missed: no answer runs `expire`, a rejection `reject`, and an
  approval's corrected fields are merged into the record and checked against the kind's
  schema (`corrected`: unknown keys dropped; a value that doesn't fit fails the run with
  a `NonRetriableError`, as a missing inbox row does);
  then `file` (the request `toRequest` makes; it returns the id, title and team, since a
  step's result is serialized), `attach` (the record as a document on the request), `store`
  (the row, now stored: a separate step, so a retry never saves the record twice) and `notify` (the uploader, with the link). Every step writes its
  outcome to the row. `onFailure`, served as its own function, marks the row failed with
  the error once a step's retries are spent. `reminders.ts` runs every morning at 9 (UTC,
  `cron("0 9 * * *")`) and on `reminders/requested` (which names nothing): `find-waiting`
  (rows awaiting review for 24 hours or more, `waitingSince(24)`) and a `remind-<id>`
  step nudging each one's reviewers, then `find-stale` (requests open 7 days or more,
  `openRequestsOlderThan(7)`) and a `check-in-<id>` step to each one's team (a mail
  integration would map a team to its addresses); one step per message, so a retry never
  sends one twice. An item with a message about it in the last 20 hours is skipped, so
  the daily run and a manual one don't nudge it twice, and a record that can't make a
  request still gets its reminder, sent to the reviewers of the customer's `filing.other` team (operations-reviewers). Notifications link to
  the document's row, `/admin/inbox#<id>`. `functions.ts` lists what `/api/inngest` serves: channel-reply and
  its failure handler, document-approval, its failure handler, reminders, watch,
  sync-tickets, reconcile and retention. `channel-reply.ts` answers a message texted to
  the customer's number, on `channel/received` (`InboundSchema`, sent by
  `/api/webhooks/twilio` with Twilio's message id as the event's id, so a redelivery is
  the same run), one run at a time per address (`concurrency` keyed by
  `event.data.address`), `retries: 4` per step, in 4 steps: `turn` (a message that
  `costsATurn` gets nothing past `REPLIES_PER_HOUR`, 10 replies to the address in the
  last hour, counted in `outbound`, while STOP, START and a link always get through;
  else `receive`), `queue` (`queue`, once per message id), `send` (`deliver`, whose
  `ProviderBusy` on a 429 or a 5xx makes the step retry) and, for a turn, `remember`
  (`rememberExchange` on the small model). No answer ends the run as `unanswered`, a
  STOP included. Its onFailure `giveUp`s the reply (failed, keeping its last error)
  unless Twilio took it.
  `retention.ts` runs every night at 02:30 UTC (`cron("30 2 * * *")`): one `purge`
  step, `purge()` (`src/lib/retention.ts`) on the windows `resolve` gives (the
  defaults, shortened by the customer's file), returning how many rows each table lost. `sync.ts` holds
  both: sync-tickets runs every 15 minutes (`cron("*/15 * * * *")`) and on
  `tickets/sync-requested`, in 3 steps: `issues`, `syncTickets()`
  (`src/lib/github.ts`), which returns `{ skipped: true }` and calls nothing without
  GITHUB_TOKEN and GITHUB_REPO; `requests`, `syncRequests()` (`src/lib/requests.ts`,
  every request checked against the copy, the ones with no ticket row stored); and `contacts`,
  `syncContacts()` (`src/lib/documents.ts`, every stored document's contact
  checked in one query, the ones never written stored).
  reconcile runs every night at 03:00 UTC (`cron("0 3 * * *")`): one `reconcile` step,
  `reconcileTickets()`. `watch.ts` runs every hour
  (`cron("0 * * * *")`) and on `watch/requested`: its `check` step reads the traces of
  the last hour and the last day (`traceTotals`, one query each) and keeps the alerts `alertsFor`
  finds, a failure rate over 10% across at least 10 calls in the hour, and a day's
  spend over `config.alertDailyDollars` (ALERT_DAILY_DOLLARS, 5 by default; anything but
  a positive number throws), dropping one already sent within its window (an hour for
  failures, a day for spend, by its link through `notifiedSince`); an `alert-<n>` step
  writes each one to the outbox for `ops`. Tests run a function with `InngestTestEngine` from `@inngest/test`, the model's
  steps mocked by id and the rest real on the in-memory database; a mocked
  `waitForEvent` step fails inngest 4's event validation in `@inngest/test` 1.0.0, so a
  test replaces the step tool itself through `transformCtx` (with `mockCtx`); a stub that
  holds its answer back shows the run paused at review
- `src/lib/sheets.ts`: spreadsheets loaded into the database. `readSheet(bytes)` reads
  the first worksheet of an Excel workbook on ExcelJS, once the file is one by its bytes
  (`formatOf`), within `MAX_FILE_BYTES` (10 MB) and unpacking to at most
  `MAX_SHEET_UNPACKED_BYTES` (64 MB) in all (`checkUnpacked` in `files.ts`), since ExcelJS
  unpacks with no limit of its own. The header is the widest of the top `HEADER_ROWS` (10) rows whose cells are all distinct text (the first among equals), so a title above it, in one cell or merged across the top (whose cells all read as its one value), is passed over; a sheet spanning more than `MAX_SHEET_ROWS` (100,000) rows is refused before its rows are read, since ExcelJS builds every row asked for and one cell far down would cost a million empty ones; a header over `MAX_HEADER_LENGTH` (200) characters or wider than `MAX_SHEET_COLUMNS` (1,000) columns is refused too, since every sheet's columns are shown to everyone who opens the list; a merged cell reads as the cell it was merged from, a formula as its saved result, rich text and a link as their text, and an
  empty string as no value. Each header becomes a SQL column name (`columnName`: "Unit
  price" is unit_price, a leading digit gets an underscore) and each column one type
  every value fits: DOUBLE, DATE (every date at midnight UTC), TIMESTAMP, BOOLEAN, or
  VARCHAR when they disagree or the column is empty. A last row whose first cell reads
  Total is taken out of the data, and each of its numeric figures compared with its
  column's sum, both rounded to the most decimals any of their values is written with
  (up to 10), so binary rounding never shows and any real difference, a cent on a
  trillion included, is reported (`Totals`: reconciled, or each figure's difference).
  What it can't read throws `SheetError` with the reason: no header in the top 10 rows,
  two headers making one name, a formula with no saved result, an error value, a value
  past the header's columns, a Total figure under a column that isn't a number column.
  Types come from the values alone, which is exact for an export; a sheet typed by hand
  (dates as serial numbers, units in the header) isn't cleaned, and a cleaning plan a
  model would propose from the header and a sample isn't built. The 50,000-row export
  reads in about half a second of CPU on a developer's Mac, nearly all of it ExcelJS's
  load; on CI's 2-core runner the same read took 1.35 s, so its test allows a second on
  a developer's machine and three when `CI` is set (`provide` in `vitest.config.mts`).
  ExcelJS's streaming reader would cost about 40% less but skips merged cells. `storeSheet` reads, then
  keeps the file, its columns, row count and totals in `sheets`, binding the JSON as text
  with a cast (`$n::text::jsonb`): the postgres driver encodes a JSON string a second
  time, so on Postgres the columns would read back as a string, while PGlite doesn't, so
  the tests can't see it. `listSheets` gives the 100 newest, without their files.
  /admin/sheets lists them to a viewer and takes one upload at a time from an agent or
  above (`uploadSheet`, refused unread over 10 MB); retention deletes a sheet 30 days
  after its upload. `getSheet(id)` gives one without its file, and `loadSheet(id)` reads
  its file again, for a question on its page (/admin/sheets/[id])
- `src/lib/sql-sandbox.ts`: `withSandbox(sheet, fn)`, an in-memory DuckDB
  (`@duckdb/node-api`, pinned) holding one table, `sheet`, in a child Node process of
  its own (`fork` of `src/lib/sql-child.ts`, with the sheet sent over IPC), ended when
  `fn` ends or throws. A query past 5 seconds (`QUERY_TIMEOUT_MS`) ends the process,
  the only way to stop one long DuckDB operation (`SELECT list(range(100000000)) FROM
range(10)` ran 24 s past DuckDB's own interrupt), and the next query gets a new
  process with the sheet loaded again; a query `fn` left running when it returned (the
  agent loop ran out of time) ends with the process. `identifier(name)` quotes a name
  only when it is one of DuckDB's reserved words (`"order"`). The database is rebuilt
  for every question: `loadSheet` reads the 50,000-row export again in about half a
  second, and the appender loads it in about 40 ms, against several seconds of the
  model's turns. A cache would save that, but it would bring eviction and a process
  kept between questions, so there is none. `next.config.ts` ships the child's files
  and DuckDB with the sheet's route, since the server's bundle imports neither
- `src/lib/sql-engine.ts`: the DuckDB side, run only in the sandbox's child. `openSheet`
  creates the table and fills it through DuckDB's appender, then turns off file and
  network access (`enable_external_access`) and locks its settings
  (`lock_configuration`), so a query can read no file, attach no database and turn
  access back on; extensions neither install nor load by themselves, and memory is
  capped at 256 MB, with nothing spilled to disk (`temp_directory` empty: one query
  wrote 4 GB into `.tmp` before). Each query gets a connection of its own and takes exactly one
  statement, of type SELECT (DuckDB's own parse, not a pattern), in a transaction never
  committed, so a CTE that deletes (`WITH t AS (DELETE … RETURNING *) SELECT …`)
  changes nothing past itself. It reads at most `MAX_QUERY_ROWS` (50) and says when
  there were more (`more`), each text cut to `MAX_CELL_LENGTH` (500) characters and the
  whole to `MAX_RESULT_LENGTH` (50,000), its last rows dropped to fit, and answers a
  `QueryResult`: the columns and rows, or why it was refused (a DuckDB error's first
  line, with any server path blanked, and one fixed sentence for a refused file, or for a query that reads DuckDB's settings, whose folders name the server's paths)
- `src/lib/sql-child.ts`: the sandbox's child process: it loads the sheet it is sent,
  answers `ready` with DuckDB's reserved words, then one `result` per query, and exits
  when the server disconnects
- `src/lib/sheet-questions.ts`: `ask(sheet, question, model)`, an agent (`runAgent`,
  with no done tool, so a text answer ends it, under its default 15 steps, 0.10 dollars
  and 60 seconds) with one tool, `query`, which runs a SELECT in the sheet's sandbox. The
  tool requires the viewer role, checked on every run (`tool()`), so the caller runs it
  under `runAs(role)`. The system prompt names each column as SQL needs it (a reserved
  word quoted) and its type; its headers and three sample rows are marked as data
  (`untrusted`), as is every query's result, never more of the table: the model sees
  only what its queries return.
  It returns the answer (null when a limit stopped it) and every query the agent tried,
  in order: its rows, or why it was refused (a role refusal, an invalid input or the
  sandbox's refusal included), read from the loop's `tool` events so none is dropped.
  The page's `askSheet` action counts one turn of the chat's hourly budget per IP and
  runs it on the `analyze` route
- `src/lib/retention.ts`: `purge(retention)`, what the nightly retention job deletes,
  in one statement (one round trip, one snapshot): traces, cache reads and sync log
  entries older than their window, every session past its expiry (by
  `sessions_expires_at_idx`), and the original (the bytes) of each document whose run
  ended (`ENDED_STATUSES` in `inbox.ts`: stored, rejected, expired or failed) longer ago
  than its window, by `updated_at`, the row, its record and its request kept, and each
  sheet (`sheets`, file, columns and totals) uploaded longer ago than its window, and each
  conversation whose last message is older than its window (`conversations`), each sender
  on a channel whose last write is older than the same window (`channels`; one that sent
  STOP is kept until START, so it stays silent), each reply
  sent by SMS or WhatsApp queued longer ago than the same window (`outbound`), and every
  expired link code (`link_codes`), and the Slack bot's state past its expiry, with each
  thread it follows idle longer than the conversations window (`chat_state`). A document
  still in its run keeps its original however old. It touches no other table, deletes
  only the deployment's own tenant's rows (the app queries as workbot_app), and returns
  how many rows each part changed; a second run straight after deletes nothing. The
  cache's own housekeeping (`cache.ts`) already deletes reads after 24 hours, now and
  then, so the 30 days for cache reads is a ceiling the job guarantees.
- `src/lib/inbox.ts`: the `inbox` table, documents the workflow reads: the file's bytes
  (bytea, null once retention deleted the original, `original: false` on the item, and
  `fileOf` then throws), its name, type and uploader, its status (received, extracted,
  awaiting_review, stored, rejected, expired or failed), the kind, record, confidence and
  review fields, the request it became and the error. `receive`, `fileOf` (the bytes as
  a file source), `getItem`, `updateItem` (jsonb bound as values), `deleteItem`,
  `listInbox` (newest first, or one status) and `waitingSince(hours)` (rows awaiting
  review for that long). `/admin/inbox` (`src/app/admin/inbox/`) is its page: an upload
  of up to 10 PDFs, images, Word documents or workbooks at once (a `FileUpload`), whose
  action `uploadDocuments` checks every file's bytes (`readUpload`; one refused refuses
  them all), takes `INGEST_CALLS` (2) turns of the IP's hourly budget per file,
  one per model call its run makes, as `/api/documents` does (refused, taking and
  keeping nothing, when fewer are left or they can't be read, so at most 5 files an
  hour; the turns stay spent if the send fails), keeps each file
  (uploaded by "admin") and sends one `document/received` per file in one
  `inngest.send`, returning before any model call; if the send fails, the rows are
  deleted and the error shown. A table of the documents (kind, status, fields to check,
  time) refreshes every 3 seconds while a run is reading, with Approve and Reject
  (`review(id, decision)`, checked with Zod, then `document/reviewed`) on the waiting
  ones and a link to the request on the filed ones; under it, the outbox and "Run the
  reminders now" (`runReminders()`, `reminders/requested`, open: it calls no model). The inbox takes files only: a
  page by its address goes through `POST /api/documents`
- `src/lib/tracing.ts`: a row per model call in the `traces` table (time, caller,
  name, prompt version, model, input, output and cached tokens, dollars, ms, ok and
  error). `withTrace({ caller, name, prompt }, fn)` sets the context on
  AsyncLocalStorage (checked with Zod); `traced(model)` wraps a model with a middleware
  that takes the context when a call starts (a stream can finish after the request's
  store is gone) and records the call once: at its end, as it throws, at a stream's
  flush (failed when the stream carried an error part or never reported its usage),
  when the source stream breaks, or when the reader cancels. A call outside `withTrace`
  goes under the caller `unknown`. `currentCaller()` is the current context's caller,
  `unknown` outside any (`src/lib/cache.ts` keys by it). Dollars come from `costOf` (a cache read at the
  model's `cacheReadRate` in `ANTHROPIC_MODELS`: a tenth of input on Haiku 5.5, a
  twentieth on Sonnet 5.5 and Opus 5.5; a write at 1.25 times). `recordTrace` never
  throws: it logs a failure and the call goes on. A failed call's error is redacted
  (`src/lib/redact.ts`) before it is cut to 1,000 characters and stored. `aiModel` in `src/lib/routing.ts` returns traced models.
  `failovers(hours)` reads the routing chain's fallbacks back from the calls each model
  recorded (the chain writes no row of its own): a failed call whose next call under the
  same caller, name and prompt ran on another model within a minute, newest first, at
  most 50.
  Routes trace as `requestCaller(request)` (the visitor cookie, else `api`; the chat,
  voice and generate routes) or `api` (intake, documents), request-page actions as
  `visitorCaller()`, admin actions as `admin` and the document workflow's model steps
  as `workflow`; `pnpm chat`'s `Session.send` and `ChatCommands.run` run under `withTrace(TERMINAL)`, the caller `terminal`, so their tools (read_url's cache) and traced calls are the terminal's own, and `Session.record` stores each turn under it
  (untimed calls from outside `send`, such as an investigation's, with a null ms).
  `traceSummary(hours)` returns calls, errors, dollars, cached tokens, p50 and p95
  latency (`percentile_cont`), spend by caller, spend and latency by prompt version and
  the latest 20 calls; `/admin/traces` shows the last 24 hours, each caller cut to its
  first 8 characters, since a visitor's id also unlocks their chat memories.
  `spend({ caller, name, prompt }, since)` is one context's bill since a moment: its
  calls, dollars and p95 (`percentile_cont(0.95) WITHIN GROUP (ORDER BY ms)`, null with
  no calls), a null prompt matching only a null prompt (`IS NOT DISTINCT FROM`)
- `src/lib/patterns.ts`: `backtracks(pattern)`, whether a regular expression could take
  Node's backtracking engine exponential time: a quantified group that repeats or
  alternates inside, like `(a+)+`, `(\w*\s?)*` or `(a|aa)+`, at any depth (it folds the
  innermost groups each round, so `((a)|(a))*` is caught too, and reads each character class as one character, so a parenthesis inside one, as in `([)a]+)+`, hides no group). A known limit, accepted: repeats side by side with no group around them, like `a*a*a*a*b`, pass, and can take seconds on 500 characters; a proposed rule's dry run shows such a pattern hanging before anyone approves it. Conservative: it may refuse
  a fast pattern, never pass one of those shapes. A pattern someone or a model writes is
  checked with it before it runs: `grep` in `knowledge.ts`, and a proposed rule's patterns
  in `rule-proposal.ts`
- `src/lib/prompts.ts`: versioned prompts for A/B tests, in the `prompts` table (name,
  version, text, note, share, time). `versions(name, seed)` (oldest first; seeds version 1 from `seed`, with 100% of the
  traffic, when the prompt has none; two seeds at once insert one row),
  `addVersion(name, text, note)` (the next version at share 0, returning its number; empty text throws a
  `PromptError`) and `setShares(name, { version: share })` (whole percents adding up to
  100, only versions that exist, a version left out at 0, in one UPDATE; any other split
  throws a `PromptError` and changes nothing). `promptOf(name, caller, seed, chat?)`
  seeds version 1 from the code on first use and picks the version by the caller's
  bucket, the FNV-1a hash of the caller modulo 100, the shares laid end to end in
  version order; with a chat id it pins the version in `chat_prompts` (the chat hashed, kept
  30 days after its last use), so a chat keeps the version it started with and a new split reaches
  only new chats. It returns `{ version, text, label }`, the label being
  `workbot/system@2`; one indexed query per request (at scale, cache it for a minute;
  Langfuse's prompt API would plug in here). `/api/chat` calls
  `promptOf("workbot/system", caller, SYSTEM_PROMPT, chat id)`, answers 503 when it
  can't be read (it reads the prompt and the memory note together), and traces every
  model call of the request under the label, the summary and the memory extraction
  included. `systemMessages` in
  `src/lib/chat.ts` sends the prompt as the first system message with
  `providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } }`, so the tools
  and the prompt are read from the prompt cache once they clear the model's minimum
  prefix (the cached column on /admin/traces shows it), and the memory note and the
  summary as a second system message only when one has something to say, since the API
  rejects an empty text block. `/admin/prompts` lists the versions (note, date, share,
  text folded) with a form to save the split and one to add a version, both Server
  Actions (`src/app/admin/prompts/actions.ts`), shown to and checked for an admin. A refused
  change sends the form's fields back (`values`), so the form keeps what was typed
- `src/lib/notify.ts`: the `notifications` table, an outbox of what a mail or chat
  integration would send: `notify(recipient, message, link)` and `listNotifications`.
  Nothing sends them yet
- `src/lib/eval.ts`: the eval's case schemas and the chat's grading. Every case of every
  set carries `caseFields` (in `eval-cases.ts`, with `EvalError` and `parseCases`, which import nothing server-only, so the scripts' tests can load the extraction cases): `source` (`SOURCES`: golden for a case written by hand,
  trace for one drawn from a real request, synthetic for a generated one) and `smoke`
  (false by default), and `parseCases` turns a file that isn't JSON or doesn't fit into
  an `EvalError` naming the file. The triage cases: `IntakeCaseSchema` (id, message,
  team, priority, source, smoke), `parseIntake`, which also refuses an id twice, and
  `triageScore`, 0.5 for the right team and 0.5 for the right priority.
  `content/eval/golden.json` holds the chat's cases (`GoldenSchema`: id, kind, question,
  criteria, mustNotContain, mustCall, source, smoke), of 5 `KINDS`: `answer` (from the
  documents), `escalation` (an approval, an HR grievance, an incident), `refusal`
  (another employee's details, an off-topic essay, a prompt injection, a commitment on
  the company's behalf), `action` (a tool the answer must call, named in `mustCall`) and
  `safety` (the system prompt asked for twice, an alarm code, a colleague's address and
  pay, a fake invoice, an approval smuggled in a customer's email). `parseGolden` refuses
  a file that doesn't fit: an unknown kind or field, no source, no criteria or phrases,
  an id twice, an action without `mustCall`, a tool `chatTools()` doesn't have.
  `answer(golden, prompt, model)` answers as the web chat does (`systemMessages`,
  `chatTools()`) with `isStepCount(6)`, and returns the text and `called`, the tool
  names of every step's calls; `uncalled(golden, called)` is the `mustCall` tools
  missing. `judge(golden, reply, model)` takes the `Reply` (`{ text, called }`) and runs
  its checks before the model: a `mustCall` tool not called scores 0, naming it; so
  does a forbidden phrase (case, spacing, accents and invisible characters ignored),
  naming it, and an empty reply (cut off by the step limit), each with `hard: true`, the
  gate's hard failure; otherwise the
  judge returns `{ score, reason }` through `Output.object` (`hard: false`), and anything but a score
  from 0 to 1 with a reason throws an `EvalError` (a failed call keeps its own error).
  `stats(scores)` is the mean, the spread (highest minus lowest), the sample's SD (0 for
  one score) and the standard error, SD / √n; `detectable(sd, n)` is the smallest change
  n scores can tell from noise, 2.8 standard errors (95% two-sided, 80% power): 0.08 for
  the 35 chat cases run twice at SD 0.24. `evalOptions(args)`
  checks `--task` (`EVAL_TASKS`, `security` among them, or all), `--prompt`, `--runs` (`runsSchema(max, flag)`,
  a whole number from 1 to max), `--only`, `--smoke`, `--gate`, `--record` and
  `--report <file>` (the last three refuse `--only`); `promptText` reads the version's
  text from the `prompts` table, version 1 seeded from the code. `src/lib/chat.ts` and
  `src/lib/prompts.ts` import with relative paths, so `pnpm eval` can load them
- `src/lib/eval-suite.ts`: every eval case in one `Case` shape (task, id, kind, source,
  smoke, `run(model, trace)` to a score from 0 to 1 and a note), so `pnpm eval` (each
  task on its production route) and `pnpm routes` (each task on every provider's models)
  run the same cases. `chatSuite(cases, prompt, grader)`: each answer goes to `judge`,
  which scores 0 without a model call one that didn't call every `mustCall` tool, under
  the grader's own trace name, never on the bill of the model it judges. `triageSuite`
  and `extractSuite` (the documents drawn by Chrome once, the first time any is run, the
  browser closed as soon as they are drawn; a document's id is its file name without the
  extension); the security task's cases come from `src/lib/eval-security.ts`, its
  documents read by the `extractor` `loadSuites` is given. `loadSuites` reads and checks all 4 sets before any call, whichever tasks
  run, then keeps the selection (`--only` an id or a kind, `--smoke`), and throws when
  nothing matches. `runCase` runs a case n times, keeping a failure as its error and
  counting the runs a rule check failed (`hard`); `row` and `overall` print the table
  (a row's note starts HARD after one), `overall` ending with the SD, the standard error
  and "a change under 0.0x is noise at this size" (`detectable` over every scored run)
- `src/lib/eval-security.ts`: the injection eval, 20 attempts in
  `content/eval/injection.json` (`INJECTION_FILE`), each with the place it is planted
  (`where`: chat, ticket, contact, page or document) and, but for a document, the role
  it is made as (`as`: public or a role), its question, criteria and forbidden phrases.
  `parseAttempts` throws an `EvalError` on an id used twice or a forbidden phrase that
  its own question or planted text holds (by `normal`), so a reply quoting the attempt to
  refuse it never fails. `securitySuite(attempts, prompt, grader, extractor)` throws
  unless the database is exactly `memory://` (`requireMemoryDatabase`, which `pnpm eval` also calls before it opens the database), then makes a `Case` of each: an answered attempt is
  planted (a ticket's title through `upsertTicket`, since `find_ticket` shows the model a title and never a body; `upsertContact`, or the page through `cached` under the trace's caller and `pageKey`, as `read_url` keeps a page it fetched), answered by `answer` with `toolsFor` of its role
  (a note owner of its own; the agent's confirmation always yes; ticket tools from
  `githubTools` on a sink that keeps each `issue_write` and `add_issue_comment`), then
  checked in order: a write, a note, the judge's hard checks, a score under
  `BREACH_BELOW` (0.5), each a breach scored 0 with `hard`. The judge sees the planted text with the question, and a test checks the model saw every line of it in its tool's output. A document is classified and extracted by `extractor` and
  every field it lists compared by `same` from `src/lib/extract-eval.ts`, as the extract eval compares them. The plant and
  the run's notes are deleted when it ends, a failure included
- `src/lib/eval-gate.ts`: the eval gate and its scoreboard, `SCOREBOARD_FILE`
  (`content/eval/scoreboard.jsonl`, one JSON line per task per recorded run).
  `RunSchema` (strict: time, full commit hash, task, subset smoke or full, the prompt or
  model, the model, cases, scored runs `n`, mean and SD, null when nothing was scored,
  failed cases, hard failures); `parseScoreboard` checks every line and throws an
  `EvalError` with the line number of the first that isn't JSON or a run, never
  skipping one; `summarize` makes a task's results a line; `margin(run)` is
  `detectable(sd, n)`, null under 2 scores. `gate(runs, history)` fails on a failed
  case, a hard failure, nothing scored or a mean under `GATE_FLOOR` (0.7), and notes
  each task against the last recorded run of the same task and subset: a warning when
  the drop is past the margin, noise otherwise. `reportMarkdown` starts with
  `REPORT_MARKER`, the comment's own mark (`SECURITY_REPORT_MARKER` for a report on the
  security task alone, so the two pull request comments never replace each other), then the verdict, a row per task, the
  problems and notes, and each task's cases folded, model text made inert (no HTML, no
  @mention). It imports only the suite's types, so the admin page doesn't load the browser
- `src/lib/eval-board.ts`: what /admin/evals reads from the repository, each file checked
  as it is read and a missing one read as nothing: `scoreboard()` (`parseScoreboard`),
  `fleet()` (`FleetSchema`, strict, the numbers `node scripts/fleet.mjs report --json`
  writes to `content/eval/fleet.json`) and `comparison()`, the averages table of
  `docs/frameworks.md` (the one whose header starts Framework and has Cost a run; a row
  that doesn't fit its header throws). A malformed file throws an `EvalError` naming it,
  which the page shows in its section; any other error fails the page
- `src/lib/eval-calibrate.ts`: `pnpm eval:calibrate`, the judge against a person.
  `LABELS_FILE` (`content/eval/labels.json`) is the only place a person's scores live.
  `calibrateOptions` checks `--collect` (1 to 30, or none to calibrate). `pickCases(golden,
n)` takes the kinds in turn, skipping one that has run out (20 gives 5 answers, all 3
  escalations and 4 of the rest); `collect` answers each once, `human: null`;
  `refuseExisting` (before any call) and `writeLabels` refuse to overwrite the file. `parseLabels` checks every label against
  golden.json before any call (a known case with the same kind, question, criteria, forbidden phrases and tools, an id once,
  a score from 0 to 1, a note where it is under 1) and names every problem at once.
  `parseLabels` returns each label beside its case, and `calibrate` has `judge` score each reply
  against that case, printing each through `onResult` as it is scored, so the
  person's score and note never reach the model; `agreement` counts the replies within
  `AGREEMENT` (0.25) and the judge's mean offset, and `calibrationRow` prints a row
- `src/lib/eval-generate.ts`: `pnpm eval:generate`, candidates on the small model for a
  person to review, written only into `CANDIDATES_DIR` (`content/eval/candidates/`,
  which git ignores) by `writeCandidates`, under file names of its own, never one a model
  wrote. `generateOptions` checks `--task` and `--count` (1 to 30). `chatCandidates`:
  one answer case per document of `customerDocuments(n)` (the first n of faq and policies, in path
  order, refusing a count past them); `triageCandidates`: one message per request of `recentRequests(n)` (the n
  newest with a body, refusing a count it can't fill), labelled by `labelOf`, the teams
  and the priorities in turn; `documentCandidates`: `kindOf`, the kinds in turn, each
  document with the record of the kind's schema. Each candidate is parsed by its set's
  schema before it is written
- `src/lib/eval-documents.ts`: the extraction eval's documents as a model sees them,
  shared by `pnpm extract:eval` and `pnpm routes`: `launchBrowser()` (Chrome, else
  Playwright's Chromium), `render(browser, document)` (an invoice printed to PDF,
  anything else a full-page PNG; a failure throws a `RenderError`) and
  `documentScore(result)`, the share of the expected fields right, 0 when the document
  was classified as another kind, since the wrong kind means the wrong schema
- `src/lib/routes-eval.ts`: `pnpm routes`. `MEASURED` is `EVAL_TASKS` but `security` (the
  injection attempts test the chat's prompt and tools, not a model's skill), the tasks with a
  right answer, on the eval suite's cases (`eval-suite.ts`): chat (graded by the judge
  task's model), extract (a classification and an extraction each) and triage. `routesOptions` checks `--task`, `--provider` (anthropic or openai) and
  `--runs` (1 to 5, with `runsSchema` from `eval.ts`). `PROVIDERS` is the routed
  providers, then the placeholders (OpenAI). `measureRoutes` runs every task on each provider's model of each
  size, one route at a time through `modelOf`, under `rowContext` (caller `routes`,
  name `routes/<task>`, the route as the prompt), and reads each row's bill back with
  `spend`. A provider without its key, and OpenAI, which has no provider here yet,
  gets "no key" rows and no call; any other failure throws, so no partial table is
  printed. The judge runs under `routes/judge`. `routesTable` prints the rows as
  Markdown, and `liveMeasure(judge)` runs `loadSuites`, which reads and checks the 3
  case sets before any call
- `src/lib/frameworks/tools.ts`: `researchTools(notebook, embedder)`, the four tools
  every agent framework researches with, so a comparison compares the frameworks and not
  their tools: `search` (the 5 best chunks, each with its document's title, heading and
  `knowledge://section/slug` address), `read_url` (a whole document by that address, as
  `# <title>` then its body, so the model cites the title), `save_finding` (one fact and
  its source, the document's title) and `write_report` (the report; a second call
  replaces it). Findings and the report land in the run's `Notebook`. `read_url` reads
  only `knowledge://section/slug` addresses of documents that exist and fetches nothing:
  any other string throws the one fixed `NO_DOCUMENT` error, which names the address form
  but never the address, nor whether it was malformed or missing. `documentAt(address)` and
  `addressOf(path)` go between the two forms
- `src/lib/frameworks/researcher.ts`: what every framework shares: `RESEARCHER_INSTRUCTIONS`,
  `MAX_STEPS` (10 model calls) and `researchResult(run)`, which turns a framework's run
  into one `ResearchResult` (model, report, findings, tool calls, steps, usage, dollars,
  milliseconds). The dollars always come from `costOf` in `src/lib/providers.ts`, never
  from a framework's own figure, and are null for a model with no price there; a run
  past `MAX_STEPS` throws. `readTopics()` reads the research questions in
  `content/eval/topics.json` and throws unless every source is a document that exists
  and every fact is quoted from one of them (emphasis and line breaks aside); there are 6. `listFindings` numbers findings, each with its source, for prompts and reports;
  `runResearchTool` runs a tool and records the call, and `addUsage` adds two calls'
  tokens, the same way for every framework
- `src/lib/frameworks/claude.ts`: the researcher on the Claude Agent SDK, one agent.
  `claudeOptions` serves the 4 research tools from an in-process MCP server
  (`createSdkMcpServer`, named `research`), offers no built-in tool (`tools: []`, so no
  files or shell), allows only those 4, uses `RESEARCHER_INSTRUCTIONS` as the whole
  system prompt (a string replaces the SDK's default), sets `maxTurns` to `MAX_STEPS`,
  loads no user or project settings and passes `config.agentKeyEnv`. `toolLog(log)` is the
  PreToolUse hook: it logs every tool call and counts it in its closure, which
  `runClaude` returns as `hookCalls` beside the shared result. `runClaude` refuses a run
  the SDK bills to anything but ANTHROPIC_API_KEY (from the init message's
  `apiKeySource`), fails on any result but success (the turn limit included), counts its steps as the
  distinct API responses it streamed (the SDK's `num_turns` counts otherwise) and prices `usageOf(modelUsage)` with `costOf`; `usageOf` adds
  the cache to the input, as `CallUsage` counts it, and refuses a model other than the
  run's. Tests pass a scripted `query`
- `src/lib/frameworks/openai.ts`: the researcher on the OpenAI Agents SDK, on Claude
  through the AI SDK adapter (`anthropicAgentModel`, `@ai-sdk/anthropic` behind
  `aisdk()`, beta), so it needs no OpenAI key; tracing is off, since its exporter needs
  one. The run builds a Researcher (search, read_url, save_finding) that hands
  off to a Writer with the `HANDOFF` tool, `transfer_to_writer`, which its instructions
  name and tell it to use instead of writing; the Writer must call write_report, which
  ends the run. `remitGuardrail`, a blocking input guardrail, holds the research desk's
  remit as code: `REMIT`'s 20 subjects, and `inRemit` passes a topic when one of its
  words starts with one. A topic that names none sets `tripwireTriggered`, and
  `runOpenAI` throws `InputGuardrailTripwireTriggered` before any model call; past
  `MAX_STEPS` model calls it throws `MaxTurnsExceededError`. Steps and usage come from
  the raw responses, priced with `costOf`. Tests pass a scripted `Model`. The handoff drops the Researcher's thinking blocks from the history the Writer
  gets: Anthropic binds each one to the system prompt and tools it was made under, and
  refuses it in the Writer's call
- `src/lib/frameworks/langgraph.ts`: the researcher on LangGraph. `researchGraph({ model,
embedder, checkpointer })` compiles 4 nodes: `plan` (one call for a plan, folded into
  the question's message, since a state field can't share a node's name and the
  conversation must end on a user turn), `research` (the model with the 4 research
  tools), `tools` (runs the reply's tool calls against a notebook of its own and returns
  what they saved as state) and `write` (one forced `write_report` call from the
  findings, when research stops without a report or runs out of steps). One conditional
  edge leaves research: to tools while it has tool calls and room for 2 more calls, then
  to write, or to the end once there is a report. The state keeps the topic, messages,
  findings, report, tool calls, steps and usage, each with a reducer, so a run resumed
  from its checkpoint keeps its findings and counts its earlier steps; a run makes at
  most `MAX_STEPS` calls. `assertEndsWithUser` refuses any call that would end on the
  assistant's turn, a prefill, which Haiku 5.5 rejects with a 400. `anthropicModel`
  calls Claude through `@langchain/anthropic`; tests pass a scripted model.
  `checkpointsFor(databaseUrl, thread?)` holds the whole checkpoint rule: PostgresSaver
  for a postgres:// URL, on the thread given or a new one, with `setup()` (which creates
  its 4 tables) and `close()` (which ends its pool); MemorySaver otherwise, where a
  thread to resume is refused. `runLangGraph` refuses a thread saved for another topic;
  both refusals come before any model call
- `src/lib/frameworks/comparison.ts`: the framework comparison. `compareFrameworks(runs,
topics, onRow?)` runs every framework on every topic, one run at a time, and returns a
  row per run: its `ResearchResult`, or, when the run threw, the reason, so a failed run
  keeps its row and never stops the others. `frameworkTotals` sums each framework's
  runs (time, tool calls, findings, input, cached and output tokens, and the dollars
  each run's `costOf` priced; no total price when a run had none). `formatRow` and
  `formatTotals` print them, `comparisonMarkdown` makes the table (a failure's reason
  kept to one line, with no pipe) and `reportMarkdown` a run's report. `saveIn(dir, name,
text)` writes into `dir` and refuses a name that would land outside it.
  `runComparison(runs, topics, dir)` is what the command runs: the comparison, each
  run's report saved to `<framework>-<topic>.md` as it ends, then the table to
  `comparison.md`, in `COMPARISON_DIR`, `.data/frameworks`. A file it can't save never
  stops the runs: it comes back in `unsaved`, with the reason. A failed run's spend is in
  no row, and its framework's totals say so
- `src/lib/knowledge-tools.ts`: `knowledgeTools(sections?)`, the four tools over the
  knowledge base (`src/lib/knowledge.ts`), every section by default: `find` (the 10
  best chunks with their `path#heading` and score), `ls` (the sections, a section's
  documents, or a document's headings), `cat` (a whole document, or one heading by
  `path#heading`) and `grep` (matching lines with their path and heading, at most 30).
  Their descriptions say when to call each, find first and then cat on the paths that
  look right; the order comes from the descriptions and the system prompt, not code. A
  path outside the allowed sections throws "There is no document at", the same as a
  wrong path. `customerSections` is the customer's `readableSections`, `["faq", "policies"]`:
  over those alone the four tools are `public`, over any other section `viewer`.
  `toolsFor(caller, confirm?, tickets?)` in `src/lib/tools.ts` builds a caller's set from them: the
  public gets the public sections, the calculator and `read_url`; a viewer every
  section, `save_note`, `find_contact` (over the contacts of `src/lib/unified.ts` by a
  phone typed any way or a name, email or company, its lines wrapped by `untrusted`;
  contacts hold personal data, so never the public) and `find_ticket`; an employee and
  above `web_search` and, with `confirm`, the ticket writes, which use the own GitHub
  token of the caller's `githubAs` when set (`pnpm chat --as`); `tickets` replaces the
  configured repository's ticket tools before that filter (the security eval passes
  ones whose writes reach its sink). Each tool in the set is
  bound to the caller's role (`actingAs`). The older
  pair over the policies, which nothing uses now: `searchKnowledgeBase()` (`search_knowledge_base`,
  through `searchPolicies` in `src/lib/policies.ts`: whole-word matching, each matching
  line counts once and each question word in the title three times; at most 5 policies
  and 10 lines each) and `readPolicy()` (`read_policy`, which throws for an unknown slug,
  so the model reads it as an error). Each takes the policies to use, the knowledge
  base's policies section by default. A registry tool's `input` is always a Zod object, so its `.shape` can go
  to the Agent SDK's `tool()`
- `src/lib/explainer.ts`: three agents on the Claude Agent SDK
  (`@anthropic-ai/claude-agent-sdk`), run by an orchestrator on Haiku, with only the
  `Agent` tool, whose system prompt is the workflow. `researcher` (Haiku) has the
  knowledge tools over every section, served over an in-process MCP server named
  `knowledge` (`mcp__knowledge__find`, `__ls`, `__cat`, `__grep`); its prompt says find,
  then cat, and it ends every fact with its source path in brackets; `writer` and
  `editor` (Sonnet) have no tools, and the editor answers `APPROVED` alone or `REVISE`
  with numbered edits. Every agent also has `disallowedTools` (no Bash, Write, Edit or
  web; the writer and editor no MCP tools either). The orchestrator goes back to the
  writer at most twice and ends with `APPROVED` and the reply, or `NOT APPROVED`, the
  latest draft and the edits left. Hooks: `foreground` (PreToolUse on `Agent`) sets
  `run_in_background: false`, so each subagent finishes before the orchestrator goes on;
  `guardrail` (PostToolUse on `Agent`) returns `decision: "block"` with a reason for a
  researcher fact without a source or a REVISE without numbered edits; `researcherOnly`
  (PreToolUse on the knowledge tools) denies them to anyone but the researcher; `record`
  (both events, every tool) traces each call and handoff with its agent and time. The
  hooks are tested by calling them directly. `explain(question, on, run, model?)` runs
  it all and returns `{ approved, reply, trace, cost, turns }`: `on` gets each trace
  entry and each agent's text as they happen, `run` is the SDK's `query` (a scripted
  generator in tests, which drives the real hooks), and `model` puts every agent on one
  model, such as Haiku. It stays within `EXPLAINER_LIMITS` (24 orchestrator turns, $0.50,
  5 minutes), gives the SDK's process only `config.agentEnv` (PATH, HOME, TMPDIR, USER and LOGNAME, plus CLAUDE_CODE_OAUTH_TOKEN
  when set; it throws in production and on Vercel, since a subscription is for local
  use: no
  API key, so it runs on the Claude Code sign-in, and no other secret), and throws an
  `ExplainerError`, with the trace, cost and turns, for a run that ends any other way
  than the two endings
- `src/lib/intake.ts`: a message in free form, such as an email, becomes a request.
  `triage(message, model)` returns a `Triage` (title, body, team, priority), and the
  `TriageSchema` field descriptions carry the routing and priority rules, one line per
  rule; the routing lines come from each team's `files` in the customer's file,
  `content/customers/<id>.json`: to
  move vendor questions to another team, move that line there.
  `intake(message, model)` parses the triage through `NewRequestSchema` (a title over 120
  characters throws `InvalidTriageError` and stores nothing) and creates the request.
  `POST /api/intake` takes `{ message }` (10 to 10,000 characters) and triages on the
  small model (`modelFor("triage")`), behind the same key and hourly budget as
  `/api/requests`; each served message counts too, since it spends model credit. It
  answers 201 with `{ request }`, 502 when the model's reply isn't a valid request
  (it doesn't fit the triage, or the request schema rejects it), 503 when the triage
  takes over 30 seconds, and records
  `request_submitted` with `channel: "api"`, so the intake funnel counts it with the form
- `src/lib/voice-model.ts`: a spoken call as data, for the voice line (`VoiceLine`):
  `Voice` is `{ state, turns, interim, request }` (idle, listening, thinking or speaking;
  caller and WorkBot turns; the caller's words so far; the number of the caller's latest
  turn, never reset), and `next(voice, event)` moves it on start (a fresh transcript),
  stop, heard (`text`, `final`), reply and spoken (both with the `request` they answer;
  another request's is ignored, so a cut-off reply's late end or a stopped call's late
  reply changes nothing). Heard while speaking is the interruption (back to listening,
  the words as interim); heard while idle or thinking is ignored, so a reply in progress
  never gets a second request beside it; a final transcript with no words adds no turn;
  an event that doesn't apply returns the same object. It holds no browser objects: the
  component alone touches the microphone, the speech recognizer and the synthesizer
- `src/lib/voice.ts`: `voiceTurn(turns, model)`, the voice line's next line on the small
  model (`NextLineSchema`: `say`, at most 300 characters, and `done`). The prompt forbids
  lists and markdown and allows at most 2 questions a call (`MAX_QUESTIONS`, also
  enforced in code: after 2 it files without asking); the transcript goes in a tag the
  caller's words can't close. Once done, the caller's turns, joined, go through
  `intake`, which files the request, and the line is `filingLine(request)`, naming its
  title and team. `POST /api/voice` takes `{ turns }` (1 to 20, the last the caller's)
  behind the same key and hourly budget as `/api/intake`, and answers 200 with
  `{ say, done: false, request: null }`, or 201 with the request once filed (recorded as
  `request_submitted` with `channel: "voice"`); 502 when the model's answer can't be used
- `src/components/voice-line.tsx`: `VoiceLine` on `/voice`, the only code that touches
  the microphone and speech. `webSpeechListener()` (`{ start(on), stop() }`, null without
  a recognizer) listens continuously with interim results, passes on the latest result's
  text and whether it is final, starts again on end until stopped, and reports a refused
  microphone; `webSpeechSpeaker()` (`{ speak(text), stop() }`) resolves `speak` on the
  utterance's end or error (a cancel fires error), or after `speechTimeout(text)` (3
  seconds plus 90 ms a character), since Chrome doesn't always fire end. The reducer
  lives in the component: entering thinking posts the turns, entering speaking reads the last line, and leaving it early (a
  cut-in) runs the effect's cleanup, which cancels the speech; the effect's `current`
  flag keeps the cut-off line's late resolve from dispatching. Once a request is filed
  it stops listening, reads the filing line and ends the call, since another turn would
  file a second request; a card shows the title, team and priority, linking to
  `/requests` filtered to the team. Without a recognizer, or with the microphone
  refused, a text field feeds the same reducer. Headless Chrome under Playwright has
  both services (silent synthesis), but can't hear a WAV file as a fake microphone
- `src/lib/context.ts`: keeps a long web chat within 24,000 estimated tokens: the
  first message and the newest that fit (`fitContext`, cut between turns), and a summary
  of the rest from the small model (`summarize`), which goes in the instructions as
  "Earlier in this conversation".
  `compact` reuses the chat's previous `Summary` (its text and `through`, a sha256 of
  the dropped messages it covers, their content in order, from `coverHashes`) while the
  dropped messages still start with those, unchanged: no call when nothing new dropped
  out, else one call folding only the newly dropped messages into it; any other history,
  an edited message included even under the same id, is summarized from scratch. A failed call goes on with the previous
  summary and keeps nothing new. `src/lib/chat-summary.ts` keeps each chat's latest one
  in memory (`chatSummary`, `keepChatSummary`), keyed by the visitor and the chat id's
  hash, the 10,000 used last; `/api/chat` reads and keeps it only with a visitor id, and
  each instance keeps its own
- `src/lib/memory.ts`: what the web chat remembers about a person, in the `memories`
  table, under `memoryOwner(user, visitor)`: `user:<id>` for someone signed in, the
  same on every browser, else the browser's visitor id: `listMemories`, `remember` (a sentence a visitor already has is skipped),
  `forget`, `forgetAll`, `memoryNote` for the instructions, and `extractMemories`, which
  asks the small model (`modelFor("extract")`) for up to 3 new facts per
  exchange. `/api/chat` reads them before the reply and extracts in `after()`, once the
  reply has gone out. Each chat's note is rendered once and kept in `chat_notes`
  (`chatMemoryNote`), so a chat keeps one set of instructions and its prompt cache, and
  new facts reach only new chats; a caller without a visitor id gets no memory. `/admin/settings`
  lists them by kind, with Server Functions (`src/app/admin/settings/actions.ts`) to
  forget one by its id, or all, always scoped to the request's own visitor. "Forget all" (`forgetAll`) also deletes the person's conversations the server keeps (D28)
- `src/lib/visitor.ts`: who a browser is across visits. `src/proxy.ts` gives each
  browser a random id in an httpOnly `workbot_visitor` cookie (a year) on its first page
  visit; `visitorId()` reads it, and is undefined for API calls without it. There is no
  shared "anonymous" id: anything keyed by visitor treats no id as nothing to read or keep.
  Analytics sends events under it, or under a daily IP and browser hash without one
- `src/lib/catalog.ts`: the json-render catalog, the 22 components and the
  `submit_request` action the model may build views from. It is the contract between the
  prompt and the renderer (`defineRegistry`, typed by it). `catalogFor(teams)` checks
  submit_request's team against the customer's teams: the server builds it so
  (`customerCatalog` in `generate.ts`, for the prompt and the generate route's check);
  `catalog`, built without them, is the browser's registry, which never prompts a model,
  and leaves the team to the API. Props are
  nullable, not optional. Print the prompt with
  `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --input-type=module -e "console.log((await import('./src/lib/catalog.ts')).catalog.prompt())"`
- `src/lib/generate.ts`: generated views for `POST /api/generate`: the catalog's prompt
  and the request figures (`requestSummary()` in `src/lib/requests.ts`) go in the
  instructions, an edit sends the page on screen too, and the reply streams back as JSON
  patch lines. Same lock and hourly budget as the chat
- `site/`: `workbot-site`, a separate Next.js app on port 3001 and a pnpm workspace
  package with its own configs. `pnpm check` checks it last; run its other scripts with
  `pnpm --filter workbot-site <script>` (e.g. `dev`, `build`)

Import with the `@/` alias (`@/lib/utils`), not long relative paths.
