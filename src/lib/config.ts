import "server-only";

import { CUSTOMER_ID, DEFAULT_CUSTOMER } from "./customer-id.ts";

/**
 * The only module that reads `process.env`. It exports typed, validated configuration
 * for the rest of the app. Each value is read from `process.env` when it is accessed,
 * not when this module loads, so code that runs per request (after `connection()`)
 * always sees the running server's environment.
 */

const ENVIRONMENTS = ["development", "preview", "production", "test"] as const;

export type Environment = (typeof ENVIRONMENTS)[number];

function isEnvironment(value: string): value is Environment {
  return (ENVIRONMENTS as readonly string[]).includes(value);
}

/**
 * Vercel sets VERCEL_ENV. On your machine it is unset, so fall back to NODE_ENV
 * (`next dev` sets "development", `next start` "production"), then "development".
 */
function readEnvironment(): Environment {
  const value =
    optional(process.env.VERCEL_ENV) ||
    optional(process.env.NODE_ENV) ||
    "development";
  if (!isEnvironment(value)) {
    throw new Error(
      `Invalid environment "${value}". Expected one of: ${ENVIRONMENTS.join(", ")}.`,
    );
  }
  return value;
}

/**
 * First 7 characters of the commit the running build came from. Vercel sets
 * VERCEL_GIT_COMMIT_SHA; on your machine it is unset, so this is "local".
 */
function readCommit(): string {
  return optional(process.env.VERCEL_GIT_COMMIT_SHA)?.slice(0, 7) || "local";
}

/** An unset or empty variable is absent: null, never "". */
function optional(value: string | undefined): string | null {
  return value?.trim() || null;
}

/**
 * A 32-byte key given as base64 (`openssl rand -base64 32`), or null when unset; any
 * other length is an error that names the variable.
 */
function secretKey(name: string): Buffer | null {
  const value = optional(process.env[name]);
  if (!value) return null;
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) {
    throw new Error(
      `${name} must be 32 bytes in base64 (make one with openssl rand -base64 32); it is ${key.length}.`,
    );
  }
  return key;
}

/**
 * `value`, the base URL `name` gives, without a trailing slash: https, or http on
 * localhost or 127.0.0.1 only (a stand-in), with no path, query or fragment; anything
 * else throws, naming the variable.
 */
function baseUrl(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid ${name} "${value}". Expected a URL.`);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (
    !(url.protocol === "https:" || (url.protocol === "http:" && local)) ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(
      `Invalid ${name} "${value}". Expected https://host (http only on localhost), with no path.`,
    );
  }
  return url.origin;
}

/**
 * Details of the running deployment. Vercel sets these system variables on every
 * build; elsewhere (local dev, CI) they are null.
 */
function readDeployment() {
  return {
    commitSha: optional(process.env.VERCEL_GIT_COMMIT_SHA),
    commitMessage: optional(process.env.VERCEL_GIT_COMMIT_MESSAGE),
    branch: optional(process.env.VERCEL_GIT_COMMIT_REF),
    gitProvider: optional(process.env.VERCEL_GIT_PROVIDER),
    repoOwner: optional(process.env.VERCEL_GIT_REPO_OWNER),
    repoSlug: optional(process.env.VERCEL_GIT_REPO_SLUG),
    /** Host of this deployment, without protocol (e.g. app-abc123.vercel.app). */
    url: optional(process.env.VERCEL_URL),
    /** Host of the project's production domain, without protocol. */
    productionUrl: optional(process.env.VERCEL_PROJECT_PRODUCTION_URL),
  };
}

export type Deployment = ReturnType<typeof readDeployment>;

/**
 * Where requests are stored: a `postgres://` (or `postgresql://`) URL for a Postgres
 * server, `memory://` exactly for a throwaway in-memory database (tests: with anything
 * after it, PGlite would store a database in a folder of that name), or null when
 * DATABASE_URL is unset, for the embedded database in `.data/pg`.
 *
 * A Neon pooled URL (its host has `-pooler`, as Vercel's Neon integration sets
 * DATABASE_URL) goes through PgBouncer, which refuses the `app.tenant` startup option
 * every connection needs (src/lib/db.ts), so it is swapped for DATABASE_URL_UNPOOLED,
 * which the integration sets beside it. Only then: DATABASE_URL_UNPOOLED never replaces
 * another URL, such as the tests' `memory://`.
 */
function readDatabaseUrl(): string | null {
  const value = optional(process.env.DATABASE_URL);
  if (value && !/^((postgres(ql)?|file):\/\/|memory:\/\/$)/.test(value)) {
    throw new Error(
      "Invalid DATABASE_URL. Expected a postgres:// or postgresql:// URL, memory://, or file://<folder>.",
    );
  }
  if (value && isNeonPooled(value)) {
    const unpooled = optional(process.env.DATABASE_URL_UNPOOLED);
    if (!unpooled || isNeonPooled(unpooled)) {
      throw new Error(
        "DATABASE_URL is a Neon pooled URL, which refuses the app.tenant startup option. Set DATABASE_URL_UNPOOLED to the direct URL (without -pooler in the host).",
      );
    }
    return unpooled;
  }
  return value;
}

/** True for a Neon pooled URL: its host's first label ends in `-pooler`. */
function isNeonPooled(url: string): boolean {
  return /^postgres(ql)?:\/\/([^@/]*@)?[^./@]+-pooler\./.test(url);
}

export const LLM_PROVIDERS = ["anthropic", "claude-cli"] as const;

export type LlmProvider = (typeof LLM_PROVIDERS)[number];

/**
 * True only on a local development server: NODE_ENV is `development` and Vercel, if
 * present, says so too. Not readEnvironment(), which falls back to "development" when
 * NODE_ENV is unset: a server started without NODE_ENV must not count as development.
 */
function isLocalDevelopment(): boolean {
  const vercel = optional(process.env.VERCEL_ENV);
  const node = optional(process.env.NODE_ENV);
  return node === "development" && (!vercel || vercel === "development");
}

/**
 * Which provider the server's model calls use: `anthropic` (the default, with
 * ANTHROPIC_API_KEY) or `claude-cli`, the Claude CLI on the developer's own subscription.
 * A subscription covers one person's own use, so `claude-cli` is refused outside the
 * development environment: it can never run on Vercel or serve other people.
 */
function readLlmProvider(): LlmProvider {
  const value = optional(process.env.LLM_PROVIDER) ?? "anthropic";
  if (!(LLM_PROVIDERS as readonly string[]).includes(value)) {
    throw new Error(
      `Invalid LLM_PROVIDER "${value}". Expected one of: ${LLM_PROVIDERS.join(", ")}.`,
    );
  }
  if (value === "claude-cli") {
    if (!isLocalDevelopment()) {
      const vercel = optional(process.env.VERCEL_ENV);
      const node = optional(process.env.NODE_ENV);
      const where =
        vercel ?? node ?? "an environment without NODE_ENV=development";
      throw new Error(
        `LLM_PROVIDER=claude-cli uses your own Claude subscription, so it is allowed only in development, not in ${where}.`,
      );
    }
  }
  return value as LlmProvider;
}

/** The day's model spend, in dollars, past which the hourly watch alerts ops. */
export const DEFAULT_ALERT_DAILY_DOLLARS = 5;

/** What every Agent SDK process needs to run, and nothing secret: PATH, HOME and TMPDIR. */
function sdkProcessEnv(): Record<string, string | undefined> {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
  };
}

export const config = {
  get environment(): Environment {
    return readEnvironment();
  },
  get commit(): string {
    return readCommit();
  },
  get deployment(): Deployment {
    return readDeployment();
  },
  get databaseUrl(): string | null {
    return readDatabaseUrl();
  },
  /** The PostHog project API key, or null: without it, analytics sends nothing. */
  get posthogKey(): string | null {
    return optional(process.env.POSTHOG_KEY);
  },
  /** The Brave Search API key, or null: without it, WorkBot has no web_search tool. */
  get braveSearchApiKey(): string | null {
    return optional(process.env.BRAVE_SEARCH_API_KEY);
  },
  /** True on Vercel, which sets VERCEL_ENV on every deployment, development included. */
  get isVercel(): boolean {
    return optional(process.env.VERCEL_ENV) !== null;
  },
  /**
   * The environment for the Agent SDK's process: only what it needs to run (PATH, HOME,
   * TMPDIR, USER, LOGNAME). Throws in production and on Vercel. No ANTHROPIC_API_KEY, so it runs on this machine's Claude Code sign-in, and
   * no other secret, such as DATABASE_URL or GITHUB_TOKEN, reaches it.
   */
  get agentEnv(): Record<string, string | undefined> {
    // A subscription covers one person's own use: never in production or on Vercel.
    const vercel = optional(process.env.VERCEL_ENV);
    const node = optional(process.env.NODE_ENV);
    if (vercel || node === "production") {
      throw new Error(
        `The Agent SDK runs on your own Claude Code sign-in, so it is for local use only, not in ${vercel ?? node}.`,
      );
    }
    return {
      ...sdkProcessEnv(),
      // Claude Code finds the sign-in in the macOS keychain by the user's name.
      USER: process.env.USER,
      LOGNAME: process.env.LOGNAME,
      // A sign-in token from `claude setup-token`, where there is no keychain login.
      ...(optional(process.env.CLAUDE_CODE_OAUTH_TOKEN)
        ? { CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN }
        : {}),
    };
  },
  /**
   * The environment for an Agent SDK run billed to ANTHROPIC_API_KEY, not the sign-in:
   * PATH, HOME and TMPDIR, and the key, which the SDK prefers to a sign-in. Throws
   * without the key. No other secret reaches the SDK's process.
   */
  get agentKeyEnv(): Record<string, string | undefined> {
    const apiKey = optional(process.env.ANTHROPIC_API_KEY);
    if (!apiKey) throw new Error("This Agent SDK run needs ANTHROPIC_API_KEY.");
    return { ...sdkProcessEnv(), ANTHROPIC_API_KEY: apiKey };
  },
  /**
   * The key that seals the tokens people connect (src/lib/secrets.ts), or null: without
   * it, no token can be connected or opened.
   */
  get secretsKey(): Buffer | null {
    return secretKey("SECRETS_KEY");
  },
  /**
   * The key SECRETS_KEY replaced, kept during a rotation so the tokens sealed under it
   * still open until `pnpm users reseal` moves them to the new key; null when unset.
   */
  get secretsKeyPrevious(): Buffer | null {
    return secretKey("SECRETS_KEY_PREVIOUS");
  },
  /**
   * The Voyage AI API key, or null: without it, knowledge search has no embedder and
   * matches words only.
   */
  get voyageApiKey(): string | null {
    return optional(process.env.VOYAGE_API_KEY);
  },
  /**
   * The GitHub repository the tickets live in, as { owner, repo }, with the token that
   * reaches it, or null unless both GITHUB_TOKEN and GITHUB_REPO are set: then nothing
   * syncs, files or comments. A GITHUB_REPO that isn't owner/repo throws.
   */
  get github(): { token: string; owner: string; repo: string } | null {
    const token = optional(process.env.GITHUB_TOKEN);
    const repo = this.githubRepo;
    if (!token || !repo) return null;
    return { token, ...repo };
  },
  /**
   * GITHUB_REPO as { owner, repo }, or null when it isn't set; one that isn't
   * owner/repo throws. The webhook needs only this, not the token.
   */
  get githubRepo(): { owner: string; repo: string } | null {
    const value = optional(process.env.GITHUB_REPO);
    if (!value) return null;
    const match = /^([\w.-]+)\/([\w.-]+)$/.exec(value);
    if (!match) {
      throw new Error(
        `Invalid GITHUB_REPO "${value}". Expected owner/repo, such as octo-org/tickets.`,
      );
    }
    return { owner: match[1], repo: match[2] };
  },
  /**
   * The secret GitHub signs each webhook delivery with (X-Hub-Signature-256), or null:
   * without it, /api/webhooks/github refuses every delivery with 401.
   */
  get githubWebhookSecret(): string | null {
    return optional(process.env.GITHUB_WEBHOOK_SECRET);
  },
  /**
   * The deployment's public address, APP_URL, without a trailing slash, or null when
   * unset: Twilio signs each webhook over the URL it called, which a server behind a
   * proxy sees differently, and sends each message's status back to it. Anything but an
   * https URL (http on localhost) with no path, query or fragment throws.
   */
  get appUrl(): string | null {
    const value = optional(process.env.APP_URL);
    return value ? baseUrl("APP_URL", value) : null;
  },
  /**
   * The Twilio account that receives and sends SMS and WhatsApp (src/lib/twilio.ts), or
   * null unless both TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are set. `apiUrl` is
   * TWILIO_API_URL, https://api.twilio.com by default: a regional host, or a stand-in on
   * localhost in the tests. A SID that isn't AC and 32 hex digits throws.
   */
  get twilio(): {
    accountSid: string;
    authToken: string;
    apiUrl: string;
  } | null {
    const accountSid = optional(process.env.TWILIO_ACCOUNT_SID);
    const authToken = optional(process.env.TWILIO_AUTH_TOKEN);
    if (!accountSid || !authToken) return null;
    if (!/^AC[0-9a-f]{32}$/.test(accountSid)) {
      throw new Error(
        "Invalid TWILIO_ACCOUNT_SID. Expected AC and 32 hex digits.",
      );
    }
    const apiUrl = baseUrl(
      "TWILIO_API_URL",
      optional(process.env.TWILIO_API_URL) ?? "https://api.twilio.com",
    );
    return { accountSid, authToken, apiUrl };
  },
  /**
   * The approved WhatsApp template, its Content SID (HX and 32 hex digits), sent in
   * place of a reply outside WhatsApp's 24-hour window, or null: then such a reply fails.
   */
  get twilioWhatsappTemplate(): string | null {
    const value = optional(process.env.TWILIO_WHATSAPP_TEMPLATE);
    if (value && !/^HX[0-9a-f]{32}$/.test(value)) {
      throw new Error(
        "Invalid TWILIO_WHATSAPP_TEMPLATE. Expected a Content SID: HX and 32 hex digits.",
      );
    }
    return value;
  },
  /**
   * The Slack app WorkBot answers as (src/lib/bot.ts), or null unless both
   * SLACK_BOT_TOKEN (xoxb-…) and SLACK_SIGNING_SECRET are set. `apiUrl` is SLACK_API_URL,
   * https://slack.com by default: a stand-in on localhost in the tests. A token that
   * isn't a bot token throws.
   */
  get slack(): {
    botToken: string;
    signingSecret: string;
    apiUrl: string;
  } | null {
    const botToken = optional(process.env.SLACK_BOT_TOKEN);
    const signingSecret = optional(process.env.SLACK_SIGNING_SECRET);
    if (!botToken || !signingSecret) return null;
    if (!/^xoxb-[A-Za-z0-9-]+$/.test(botToken)) {
      throw new Error("Invalid SLACK_BOT_TOKEN. Expected a bot token: xoxb-…");
    }
    const apiUrl = baseUrl(
      "SLACK_API_URL",
      optional(process.env.SLACK_API_URL) ?? "https://slack.com",
    );
    return { botToken, signingSecret, apiUrl };
  },
  /**
   * Inngest Cloud's event key, which sending events needs, or null. Inngest's Vercel
   * integration sets it on Vercel; locally the dev server needs none.
   */
  get inngestEventKey(): string | null {
    return optional(process.env.INNGEST_EVENT_KEY);
  },
  /**
   * Inngest Cloud's signing key, which signs the calls to /api/inngest, or null. Without
   * it the Inngest client runs in dev mode, against the local dev server (pnpm inngest),
   * so INNGEST_DEV is never read: this module stays the only one that reads the
   * environment, and tests run in dev mode with no setup.
   */
  get inngestSigningKey(): string | null {
    return optional(process.env.INNGEST_SIGNING_KEY);
  },
  /**
   * The day's model spend, in dollars, past which the watch (src/inngest/watch.ts)
   * alerts ops: ALERT_DAILY_DOLLARS, 5 by default. Anything but a positive number throws,
   * never falling back to the default.
   */
  get alertDailyDollars(): number {
    const value = optional(process.env.ALERT_DAILY_DOLLARS);
    if (value === null) return DEFAULT_ALERT_DAILY_DOLLARS;
    const dollars = Number(value);
    if (
      !/^\d+(\.\d+)?$/.test(value) ||
      !Number.isFinite(dollars) ||
      dollars <= 0
    ) {
      throw new Error(
        "Invalid ALERT_DAILY_DOLLARS. Expected a positive number of dollars, such as 5 or 12.5.",
      );
    }
    return dollars;
  },
  /**
   * Whether Inngest may run in dev mode, which skips request signatures: only off
   * Vercel (or on Vercel's development environment) and outside a production build, so a
   * local `pnpm dev` and the tests use the dev server, and a deployment never does.
   */
  get inngestDevAllowed(): boolean {
    const vercel = optional(process.env.VERCEL_ENV);
    const node = optional(process.env.NODE_ENV);
    return (
      (node === "development" || node === "test") &&
      (!vercel || vercel === "development")
    );
  },
  /** The Anthropic API key, or null: without it, the web chat answers 503. */
  get anthropicApiKey(): string | null {
    return optional(process.env.ANTHROPIC_API_KEY);
  },
  /**
   * The model overrides (ROUTES), `task=provider/size` pairs such as
   * `generate=anthropic/small`, or null for the routing table as it is; the routing
   * module checks them (`src/lib/routing.ts`).
   */
  get routes(): string | null {
    return optional(process.env.ROUTES);
  },
  /**
   * The customer this deployment serves (CUSTOMER): the id of its file,
   * `content/customers/<id>.json`, `fieldstone-supply` when unset. Lowercase letters,
   * digits and dashes only, so it can never name a file outside that folder; whether
   * the file exists is checked when the customer is read (`src/lib/customer.ts`).
   */
  get customer(): string {
    const value = optional(process.env.CUSTOMER) ?? DEFAULT_CUSTOMER;
    if (!CUSTOMER_ID.test(value)) {
      throw new Error(
        `CUSTOMER is "${value}". Expected the id of a customer, such as fieldstone-supply: lowercase letters, digits and dashes.`,
      );
    }
    return value;
  },
  /**
   * A rehearsed outage (OUTAGE): a provider name or a model id whose calls fail with a
   * 503 before the network, or null. Refused outside development and test, so it can
   * never take a deploy's models down; the routing module checks the value.
   */
  get outage(): string | null {
    const value = optional(process.env.OUTAGE);
    // As claude-cli: a local development server, or the tests; a server started without
    // NODE_ENV is neither.
    const testing =
      optional(process.env.NODE_ENV) === "test" &&
      !optional(process.env.VERCEL_ENV);
    if (value && !isLocalDevelopment() && !testing) {
      const where =
        optional(process.env.VERCEL_ENV) ??
        optional(process.env.NODE_ENV) ??
        "an environment without NODE_ENV=development";
      throw new Error(
        `OUTAGE rehearses an outage on your own machine, so it is allowed only in development and test, not in ${where}.`,
      );
    }
    return value;
  },
  /** The provider the server's model calls use; see readLlmProvider. */
  get llmProvider(): LlmProvider {
    return readLlmProvider();
  },
};
