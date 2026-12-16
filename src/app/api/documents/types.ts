import { z } from "zod";

import {
  ApiWorkRequestSchema,
  ErrorResponseSchema,
} from "@/app/api/intake/types";
import { StoredDocumentSchema } from "@/lib/documents";

/** The most bytes a JSON body may have: room for the longest text, escaped. */
export const MAX_JSON_BYTES = 256_000;
/** The longest text a JSON body may carry; extraction reads the first 20,000 characters. */
export const TEXT_MAX_LENGTH = 100_000;

/**
 * A JSON body names its document: `{ text }`, or `{ url }`, a public http or https
 * page. A file comes as multipart form data instead, under `document`.
 */
export const DocumentBody = z.union([
  z.strictObject({
    text: z
      .string()
      .trim()
      .min(1, "Give the document's text.")
      .max(
        TEXT_MAX_LENGTH,
        `The text can be ${TEXT_MAX_LENGTH.toLocaleString("en-US")} characters at most.`,
      ),
  }),
  z.strictObject({
    url: z.url({
      protocol: /^https?$/,
      error: "Give an http or https URL.",
    }),
  }),
]);
export const PostRequestSchema = DocumentBody;

/** A stored document, with createdAt as an ISO 8601 string. */
export const ApiDocumentSchema = StoredDocumentSchema.extend({
  createdAt: z.iso.datetime(),
});

/** 201: the request filed from the document, and the record read from it. */
export const PostResponseSchema = z.object({
  request: ApiWorkRequestSchema,
  document: ApiDocumentSchema,
});

export { ErrorResponseSchema };

export type PostRequest = z.infer<typeof PostRequestSchema>;
export type PostResponse = z.infer<typeof PostResponseSchema>;
export type ApiDocument = z.infer<typeof ApiDocumentSchema>;
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
