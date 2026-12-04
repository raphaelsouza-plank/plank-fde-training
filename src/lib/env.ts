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

export const env = {
  environment: readEnvironment(),
  version: readVersion(),
} as const;
