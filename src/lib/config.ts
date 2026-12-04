import "server-only";

/**
 * The only module that reads `process.env`. It validates each value once, when the
 * server starts, and exports typed configuration for the rest of the app.
 */

const ENVIRONMENTS = ["development", "preview", "production", "test"] as const;

export type Environment = (typeof ENVIRONMENTS)[number];

function isEnvironment(value: string): value is Environment {
  return (ENVIRONMENTS as readonly string[]).includes(value);
}

/** Vercel sets VERCEL_ENV; elsewhere fall back to NODE_ENV. */
function readEnvironment(): Environment {
  const value = process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development";
  if (!isEnvironment(value)) {
    throw new Error(
      `Invalid environment "${value}". Expected one of: ${ENVIRONMENTS.join(", ")}.`,
    );
  }
  return value;
}

/** Short commit SHA of the running build, set by Vercel; "local" elsewhere. */
function readVersion(): string {
  return process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || "local";
}

/** An unset or empty variable is absent: null, never "". */
function optional(value: string | undefined): string | null {
  return value?.trim() || null;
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

export const config = {
  environment: readEnvironment(),
  version: readVersion(),
  deployment: readDeployment(),
} as const;
