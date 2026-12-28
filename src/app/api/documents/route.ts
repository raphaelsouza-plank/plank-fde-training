import { track } from "@/lib/analytics";
import { ModelError, modelFor } from "@/lib/routing";
import {
  CHAT_REQUESTS_PER_HOUR,
  chatRequestsLeft,
  checkChatAccess,
  clientIp,
  peekChatRequest,
  takeChatRequest,
  type ChatQuota,
} from "@/lib/chat-access";
import { ingest, INGEST_CALLS, type StoredDocument } from "@/lib/documents";
import {
  ExtractError,
  MAX_FILE_BYTES,
  MEDIA_TYPES,
  type MediaType,
  type Source,
} from "@/lib/extract";
import { readBody } from "@/lib/http";
import { type WorkRequest } from "@/lib/request-model";
import { checkUrl, ReadPageError } from "@/lib/web";
import { API_TENANT, withTrace } from "@/lib/tracing";

import {
  MAX_JSON_BYTES,
  PostRequestSchema,
  type ApiDocument,
  type ErrorResponse,
  type PostResponse,
} from "./types";
import { customer } from "@/lib/customer";

/** Classify and extract, each a call on the small model, fit well within this. */
export const maxDuration = 120;

const headers = { "Cache-Control": "no-store" };

/** The largest multipart body: the largest file, plus room for the form's framing. */
const MAX_MULTIPART_BYTES = Math.max(...Object.values(MAX_FILE_BYTES)) + 64_000;

type Issue = { code: string; message: string; path: PropertyKey[] };

/**
 * File a request from a document: POST /api/documents
 *
 * Takes the document one of two ways, told apart by one check: a multipart/form-data
 * body is a file under `document` (a PDF, PNG, JPEG or WebP, whose type is checked before
 * a byte is read, 5 MB at most for an image and 32 MB for a PDF); anything else is JSON,
 * `{ text }` or `{ url }`, a public http or https page (checked with checkUrl).
 * `ingest` classifies it, extracts its record, files the request `toRequest` makes and
 * keeps the record. Answers 201 with `{ request, document }`, and records
 * `request_submitted` with `channel: "document"`.
 *
 * The same lock as /api/intake: `Authorization: Bearer <CHAT_API_SECRET>`, and the
 * client IP's hourly budget, shared with the chat: a document costs 2 turns, one per
 * model call (429 with Retry-After when fewer are left), and a wrong key costs 1.
 *
 * 400 for a bad body, file or address; 502 when the model can't say what the document is
 * or give its record, or the page can't be read, and nothing is stored; 503 when the
 * model, the database or the budget can't be used.
 */
export async function POST(request: Request) {
  return withTrace(
    { tenant: API_TENANT, name: "documents", prompt: "documents-v1" },
    () => post(request),
  );
}

async function post(request: Request) {
  const access = checkChatAccess(request.headers.get("Authorization"));
  if (access === "unconfigured") {
    console.error(
      "/api/documents: CHAT_API_SECRET is not set; refusing outside development.",
    );
    return unavailable();
  }

  const ip = clientIp(request.headers);
  const peek = await quotaOr503(() => peekChatRequest(ip));
  if (peek instanceof Response) return peek;
  if (!peek.allowed) return limited(peek.retryAfterSeconds);
  if (access === "unauthorized") {
    // A wrong key counts, so keys can't be guessed without limit.
    const counted = await quotaOr503(() => takeChatRequest(ip));
    if (counted instanceof Response) return counted;
    return unauthorized();
  }

  const read = isMultipart(request)
    ? await fileSource(request)
    : await jsonSource(request);
  if (!("source" in read)) return invalid(read.issues);

  let model;
  try {
    model = modelFor("extract");
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    console.error(`/api/documents: ${error.message}`);
    return unavailable();
  }

  // Counted once it is about to be served: one turn per model call.
  const left = await quotaOr503(async () => ({
    allowed: (await chatRequestsLeft(ip)) >= INGEST_CALLS,
    retryAfterSeconds: 3_600,
  }));
  if (left instanceof Response) return left;
  if (!left.allowed) return limited(left.retryAfterSeconds);
  for (let turn = 0; turn < INGEST_CALLS; turn += 1) {
    const quota = await quotaOr503(() => takeChatRequest(ip));
    if (quota instanceof Response) return quota;
    if (!quota.allowed) return limited(quota.retryAfterSeconds);
  }

  let filed: { request: WorkRequest; document: StoredDocument };
  try {
    filed = await ingest(read.source, read.name, model);
  } catch (error) {
    if (error instanceof ExtractError || error instanceof ReadPageError) {
      console.error(`/api/documents: ${error.message}`);
      return Response.json(
        {
          error:
            error instanceof ReadPageError
              ? `The page couldn't be read: ${error.message}`
              : `The document couldn't be read: ${error.message}`,
          issues: [],
        } satisfies ErrorResponse,
        { status: 502, headers },
      );
    }
    console.error(`/api/documents: the document can't be filed: ${error}`);
    return unavailable();
  }

  // The request is filed: a failure to record it in analytics mustn't say otherwise.
  try {
    await track("request_submitted", {
      requestId: filed.request.id,
      team: filed.request.team,
      priority: filed.request.priority,
      channel: "document",
    });
  } catch (error) {
    console.error(`/api/documents: request_submitted not recorded: ${error}`);
  }
  return Response.json(
    {
      request: {
        ...filed.request,
        createdAt: filed.request.createdAt.toISOString(),
      },
      document: toJson(filed.document),
    } satisfies PostResponse,
    { status: 201, headers },
  );
}

type Read = { source: Source; name: string } | { issues: Issue[] };

/** The one check that tells the two shapes apart. */
function isMultipart(request: Request): boolean {
  return (request.headers.get("Content-Type") ?? "")
    .toLowerCase()
    .startsWith("multipart/form-data");
}

/** A file under `document`: its type and size are checked before its bytes are read. */
async function fileSource(request: Request): Promise<Read> {
  const length = Number(request.headers.get("Content-Length") ?? "0");
  if (length > MAX_MULTIPART_BYTES) {
    return {
      issues: [
        {
          code: "too_big",
          message:
            "The file can be 32 MB at most for a PDF, 5 MB for an image.",
          path: ["document"],
        },
      ],
    };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return {
      issues: [
        {
          code: "invalid_form",
          message: "The form data can't be read.",
          path: [],
        },
      ],
    };
  }
  const file = form.get("document");
  if (!(file instanceof File) || file.size === 0) {
    return {
      issues: [
        {
          code: "invalid_type",
          message: "Send the file under document.",
          path: ["document"],
        },
      ],
    };
  }
  const mediaType = file.type.split(";")[0]!.trim().toLowerCase();
  if (!(MEDIA_TYPES as readonly string[]).includes(mediaType)) {
    return {
      issues: [
        {
          code: "invalid_value",
          message: `The file must be a PDF, PNG, JPEG or WebP, not ${mediaType || "an unknown type"}.`,
          path: ["document"],
        },
      ],
    };
  }
  const limit = MAX_FILE_BYTES[mediaType as MediaType];
  if (file.size > limit) {
    return {
      issues: [
        {
          code: "too_big",
          message: `A ${mediaType} file can be ${limit / 1024 / 1024} MB at most.`,
          path: ["document"],
        },
      ],
    };
  }
  return {
    source: {
      kind: "file",
      data: new Uint8Array(await file.arrayBuffer()),
      mediaType: mediaType as MediaType,
    },
    name: file.name || "Document",
  };
}

/** `{ text }` or `{ url }` as JSON; a URL must be a public http or https address. */
async function jsonSource(request: Request): Promise<Read> {
  const text = await readBody(request, MAX_JSON_BYTES);
  if (text === null) {
    return {
      issues: [
        {
          code: "too_big",
          message: `The body can be at most ${MAX_JSON_BYTES / 1_000} KB.`,
          path: [],
        },
      ],
    };
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return {
      issues: [
        { code: "invalid_json", message: "Body must be valid JSON.", path: [] },
      ],
    };
  }
  const input = PostRequestSchema.safeParse(body);
  if (!input.success) return { issues: input.error.issues };
  if ("text" in input.data) {
    return { source: { kind: "text", text: input.data.text }, name: "Text" };
  }
  const url = new URL(input.data.url);
  try {
    await checkUrl(url);
  } catch (error) {
    if (!(error instanceof ReadPageError)) throw error;
    return {
      issues: [{ code: "invalid_url", message: error.message, path: ["url"] }],
    };
  }
  return { source: { kind: "url", url: url.toString() }, name: url.toString() };
}

/** The hour's budget, or a 503 when it can't be read. */
async function quotaOr503(
  read: () => Promise<ChatQuota>,
): Promise<ChatQuota | Response> {
  try {
    return await read();
  } catch (error) {
    console.error(
      `/api/documents: the request limit can't be checked: ${error}`,
    );
    return unavailable();
  }
}

function toJson(document: StoredDocument): ApiDocument {
  return { ...document, createdAt: document.createdAt.toISOString() };
}

/** 401: no key, or the wrong one. */
function unauthorized() {
  return Response.json(
    {
      error: `Send ${customer.assistant}'s access key as Authorization: Bearer <key>.`,
      issues: [],
    } satisfies ErrorResponse,
    {
      status: 401,
      headers: { ...headers, "WWW-Authenticate": 'Bearer realm="chat"' },
    },
  );
}

/** 429: this IP hasn't the 2 turns a document costs left this hour. */
function limited(retryAfterSeconds: number) {
  return Response.json(
    {
      error: `Too many tries: at most ${CHAT_REQUESTS_PER_HOUR} turns an hour, shared with the chat, and a document takes ${INGEST_CALLS}. Try again later.`,
      issues: [],
    } satisfies ErrorResponse,
    {
      status: 429,
      headers: { ...headers, "Retry-After": String(retryAfterSeconds) },
    },
  );
}

/** 503: documents can't be filed here right now; the detail is in the log. */
function unavailable() {
  return Response.json(
    {
      error: "Filing documents is not available right now.",
      issues: [],
    } satisfies ErrorResponse,
    { status: 503, headers },
  );
}

function invalid(issues: Issue[]) {
  return Response.json(
    {
      error: "Invalid request",
      issues: issues as ErrorResponse["issues"],
    } satisfies ErrorResponse,
    { status: 400, headers },
  );
}
