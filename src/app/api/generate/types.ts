import { z } from "zod";

/** The request body's size at most, in bytes: a prompt and the page on screen. */
export const MAX_BODY_BYTES = 50_000;

/** Elements a page on screen can have at most. */
export const MAX_ELEMENTS = 200;

/** Characters of a page's state, as JSON, at most. */
export const MAX_STATE_LENGTH = 20_000;

/** Characters of a prompt at most. */
export const MAX_PROMPT_LENGTH = 2_000;

/**
 * A json-render spec, the page on screen: its root element's key, its elements by key,
 * and its state. The components and their props are checked against the catalog after
 * this, with `catalog.validate`.
 */
export const SpecSchema = z.object({
  root: z.string().min(1),
  elements: z
    .record(
      z.string(),
      z.looseObject({
        type: z.string(),
        props: z.record(z.string(), z.unknown()),
        children: z.array(z.string()).optional(),
      }),
    )
    .refine((elements) => Object.keys(elements).length <= MAX_ELEMENTS, {
      message: `A page can have at most ${MAX_ELEMENTS} elements.`,
    }),
  state: z
    .record(z.string(), z.unknown())
    .refine((state) => JSON.stringify(state).length <= MAX_STATE_LENGTH, {
      message: `A page's state can be at most ${MAX_STATE_LENGTH} characters.`,
    })
    .optional(),
});

/** What to build, and for an edit, the page to change. */
export const PostRequestSchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(1, "Say what the page should show.")
    .max(
      MAX_PROMPT_LENGTH,
      `The prompt can be at most ${MAX_PROMPT_LENGTH} characters.`,
    ),
  currentSpec: SpecSchema.optional(),
});

export type PostRequest = z.infer<typeof PostRequestSchema>;

/** The body of a 400, 401, 429 or 503. */
export const ErrorResponseSchema = z.object({
  error: z.string(),
  issues: z.array(
    z.looseObject({
      code: z.string(),
      message: z.string(),
      path: z.array(z.union([z.string(), z.number()])),
    }),
  ),
});

export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
