# plank-fde-training

Your project for Plank's [AI FDE Course](https://joinplank.com/ai-fde-course).

One repository for the whole course. Day 1 scaffolds it, and every day after
adds to it: WorkBot, an enterprise workflow platform, grows here week by week.
There are no per-day folders. The project is the deliverable.

## How verification works

When you finish a day, open the day's page in the course and press
**Verify Day N**. Plank reads this public repository (it never writes to it)
and checks whether the commits since your last verified day are broadly that
day's work. What the day ships is the yardstick, and partial progress counts.
Days verify in order.

Keep commits small and messages honest. They are what the check reads.

## Structure

Yours to decide. WorkBot is config-first in one package, with the site beside it
(`site/`): what a customer changes is in `content/` (its file, its settings, its rules,
its kinds of record), and the code reads it (D22,
[docs/config.md](docs/config.md)). A monorepo of `apps/` and `packages/` is written
down, with when it would be worth it, in [docs/architecture.md](docs/architecture.md),
Tradeoffs, but not built.

## Deploy

Vercel hosts the app. `vercel --prod` (`pnpm dlx vercel --prod` without a global
install) builds and serves it from a linked project; `pnpm check` and `pnpm build` run
the same checks and build a deploy would, so run them first, and `/pre-deploy` before a
release.

- **Customer:** a deployment serves one customer, the one `CUSTOMER` names
  (`fieldstone-supply` when unset; `harbor-dental` is the other), so a tenant is a
  build: set `CUSTOMER` before `pnpm build`, in each Vercel project's environment.
- **Database:** a Postgres with the pgvector extension, which the knowledge search
  needs (Neon from the Vercel Marketplace has it and sets `DATABASE_URL`). WorkBot
  creates its tables on first use.
- **Workflows:** Inngest Cloud connects through Inngest's Vercel integration, which sets
  `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` and syncs the functions from
  `/api/inngest` on every deploy: document approval, the reminders, the hourly
  watch that alerts ops on failures and spend, and the ticket sync every 15 minutes. Without the signing key a deployment
  refuses Inngest's calls.
- **Keys:** `.env.example` lists every key and what it does. A deployment needs at least
  `DATABASE_URL` and `ANTHROPIC_API_KEY`; the rest are optional. Staff pages and routes need
  a key from `pnpm users` (sign in at `/sign-in`); the public chat is held by the hourly
  budget per IP below.
  `CLAUDE_CODE_OAUTH_TOKEN` and `LLM_PROVIDER=claude-cli` are for local use only.
- **Tickets:** WorkBot finds, files and comments on GitHub issues in one repository,
  through GitHub's own MCP server, and keeps a copy that syncs every 15 minutes
  (`/admin/tickets`). It needs `GITHUB_TOKEN`, a fine-grained token for that repository
  with the Issues permission and an expiry, and `GITHUB_REPO` (`owner/repo`); without
  both, no ticket tool is offered and the sync does nothing. Both are read only in
  `src/lib/config.ts`, and the ticket tools are in the terminal (`pnpm chat`) only, never
  the web chat. The 3 routes it could take are compared in
  [docs/integrations.md](docs/integrations.md).
- **Data layer:** tickets and contacts from every source are kept in one shape, sorted
  by the rules in `content/rules.rules` and the customer's own, and kept fresh three ways: the pull every
  15 minutes, GitHub's webhook and a reconciliation every night (D21). To get changes
  as they happen, add a webhook in the repository's Settings → Webhooks for each
  deployment that has a public address. Point it at `/api/webhooks/github`, with
  content type `application/json` and the Issues event, and set its secret as
  `GITHUB_WEBHOOK_SECRET`. Without the secret, every delivery is refused and only the
  pull brings changes. The shape, the paths, the rules and the reference run's figures
  are in [docs/data-layer.md](docs/data-layer.md).
- **SMS and WhatsApp:** with a Twilio account, people text the customer's `phone`
  setting and get WorkBot's answer in their conversation. Set `TWILIO_ACCOUNT_SID`,
  `TWILIO_AUTH_TOKEN` and `APP_URL` (the deployment's public address, which Twilio's
  signature is checked over), point the number's incoming messages at
  `/api/webhooks/twilio`, and set `TWILIO_WHATSAPP_TEMPLATE` to an approved template
  for replies outside WhatsApp's 24-hour window. Each reply and where it stands is on
  `/admin/channels`.
- **Slack:** mention WorkBot in a channel and it answers in a thread under the message,
  then answers every later message in that thread, the thread being the conversation.
  Create the Slack app from the manifest in [docs/channels.md](docs/channels.md) and set
  `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET`.
- **Environments:** each one has its own Vercel project or environment, its own keys and
  its own database, never shared. Preview deployments (every branch and pull request)
  are staging; the production branch, `main`, is production. Give staging its own
  Anthropic key with a low spend limit, and its own Inngest
  environment, so nothing tried there reaches production's data or bill.

**Rate limits.** The chat allows 10 requests an hour per IP, counted in the database,
and 20 messages in 5 minutes per browser, counted in memory. The memory count is the
simplest that works on one instance: behind several instances each counts only its
own calls, so a product moves those buckets to the database or a cache.

**Personal data.** The traces (`/admin/traces`) hold no message content: counts,
tokens, dollars and timings, and for a failed call the provider's error text, cut to
1,000 characters, which could quote part of a request. A visitor shows as the first 8
characters of their id. The analytics events hold ids, not names or text. The chat's
memory is kept per visitor, and a visitor can erase it at `/admin/settings`. A hosted
trace tool would need the same restraint, or a filter in front of it that strips
content and personal data before anything leaves.

## Your profile

Every verified day appears on your public profile at
`joinplank.com/fde/<your-github-login>`, with what you shipped and the skills
it added. The repository description links to it; add the same link as the
repository's website so it shows under the name.
