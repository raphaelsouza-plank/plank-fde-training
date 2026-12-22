import { z } from "zod";

/**
 * What every eval case file shares, with no server-only import, so the scripts' tests
 * can load the extraction cases: each case's source and smoke flag, the error a bad
 * file or option throws, and the parser that turns a file into checked cases.
 */

/** Where a case came from: written by hand, drawn from a real trace or request, or generated. */
export const SOURCES = ["golden", "trace", "synthetic"] as const;
export type Source = (typeof SOURCES)[number];

/** The fields every case of every set carries: its source, and whether it is in the smoke subset. */
export const caseFields = {
  source: z.enum(SOURCES, {
    error: `A case's source is one of ${SOURCES.join(", ")}.`,
  }),
  smoke: z.boolean().default(false),
};

/** An eval can't run as asked: a bad case file, option or prompt version. */
export class EvalError extends Error {
  override name = "EvalError";
}

/** `file`'s JSON text parsed by `schema`; anything that doesn't fit throws an EvalError. */
export function parseCases<T>(
  text: string,
  file: string,
  schema: z.ZodType<T>,
): T {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new EvalError(
      `${file} isn't valid JSON: ${(error as Error).message}`,
    );
  }
  const cases = schema.safeParse(json);
  if (!cases.success) {
    throw new EvalError(
      `${file} doesn't fit its schema:\n${z.prettifyError(cases.error)}`,
    );
  }
  return cases.data;
}
