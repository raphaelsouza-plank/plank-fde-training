import { withLeftOutProps } from "@/lib/catalog";
import { ModelError, modelFor } from "@/lib/routing";
import {
  CHAT_REQUESTS_PER_HOUR,
  checkChatAccess,
  clientIp,
  peekChatRequest,
  takeChatRequest,
  type ChatQuota,
} from "@/lib/chat-access";
import { customerCatalog, streamView } from "@/lib/generate";
import { readBody } from "@/lib/http";
import { requestSummary } from "@/lib/requests";
import { withTrace } from "@/lib/tracing";
import { visitorTenant } from "@/lib/visitor";

import { MAX_BODY_BYTES, PostRequestSchema, type ErrorResponse } from "./types";
import { customer } from "@/lib/customer";

const headers = { "Cache-Control": "no-store" };

/** Seconds a view may stream at most. */
export const maxDuration = 60;

/**
 * Generate a view: POST /api/generate
 *
 * Takes `{ prompt, currentSpec? }`: what to build, and for an edit the page on screen,
 * a json-render spec. Answers a plain-text stream of JSON patch lines that build the
 * page, the first setting `/root`, from the request figures. The same lock as the chat:
 * `Authorization: Bearer <CHAT_API_SECRET>` (401 without; open on a local dev server when
 * no secret is set, 503 elsewhere), and 10 served requests an hour per client IP, shared
 * with the chat (429 with Retry-After). A bad body is a 400 before any stream starts.
 *
 * A text stream carries no error events: a reply that fails midway just ends, and the
 * page that renders it says so when no root came back.
 */
export async function POST(request: Request) {
  return withTrace(
    { tenant: await visitorTenant(), name: "generate", prompt: "generate-v1" },
    () => post(request),
  );
}

async function post(request: Request) {
  const access = checkChatAccess(request.headers.get("Authorization"));
  if (access === "unauthorized") {
    return Response.json(
      {
        error: "Send the chat's secret as Authorization: Bearer <secret>.",
        issues: [],
      } satisfies ErrorResponse,
      {
        status: 401,
        headers: { ...headers, "WWW-Authenticate": 'Bearer realm="chat"' },
      },
    );
  }
  if (access === "unconfigured") {
    console.error(
      "/api/generate: CHAT_API_SECRET is not set; refusing outside development.",
    );
    return unavailable();
  }

  const text = await readBody(request, MAX_BODY_BYTES);
  if (text === null) {
    return invalid([
      {
        code: "too_big",
        message: `The body can be at most ${MAX_BODY_BYTES / 1_000} KB.`,
        path: [],
      },
    ]);
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return invalid([
      { code: "invalid_json", message: "Body must be valid JSON.", path: [] },
    ]);
  }

  const input = PostRequestSchema.safeParse(body);
  if (!input.success) return invalid(input.error.issues);

  const { prompt } = input.data;
  let currentSpec;
  if (input.data.currentSpec) {
    // A left-out nullable prop draws fine, so it mustn't block an edit.
    const page = customerCatalog.validate(
      withLeftOutProps(input.data.currentSpec),
    );
    if (!page.success) {
      return invalid([
        {
          code: "invalid_spec",
          message: `The current page doesn't match ${customer.assistant}'s components.`,
          path: ["currentSpec"],
        },
      ]);
    }
    currentSpec = page.data;
  }

  let model;
  try {
    model = modelFor("generate");
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    console.error(`/api/generate: ${error.message}`);
    return unavailable();
  }

  // Check the hour's budget before reading the figures, so a caller over the limit costs
  // no queries; the request is counted only once it is about to be served.
  const ip = clientIp(request.headers);
  const peek = await quotaOr503(() => peekChatRequest(ip));
  if (peek instanceof Response) return peek;
  if (!peek.allowed) return limited(peek.retryAfterSeconds);

  let summary;
  try {
    summary = await requestSummary();
  } catch (error) {
    console.error(`/api/generate: the requests can't be read: ${error}`);
    return unavailable();
  }

  const quota = await quotaOr503(() => takeChatRequest(ip));
  if (quota instanceof Response) return quota;
  if (!quota.allowed) return limited(quota.retryAfterSeconds);

  return streamView({
    model,
    summary,
    prompt,
    currentSpec,
    headers,
    signal: request.signal,
  });
}

/** The hour's budget, or a 503 when it can't be read. */
async function quotaOr503(
  read: () => Promise<ChatQuota>,
): Promise<ChatQuota | Response> {
  try {
    return await read();
  } catch (error) {
    console.error(
      `/api/generate: the request limit can't be checked: ${error}`,
    );
    return unavailable();
  }
}

/** 429: this IP used its hour's budget, shared by the chat and views. */
function limited(retryAfterSeconds: number) {
  return Response.json(
    {
      error: `At most ${CHAT_REQUESTS_PER_HOUR} chats and views an hour; try again later.`,
      issues: [],
    } satisfies ErrorResponse,
    {
      status: 429,
      headers: { ...headers, "Retry-After": String(retryAfterSeconds) },
    },
  );
}

/** 503: the view can't be built here; the detail is in the log. */
function unavailable() {
  return Response.json(
    {
      error: "Views are not available right now.",
      issues: [],
    } satisfies ErrorResponse,
    { status: 503, headers },
  );
}

function invalid(
  issues: { code: string; message: string; path: PropertyKey[] }[],
) {
  return Response.json(
    {
      error: "Invalid request",
      issues: issues as ErrorResponse["issues"],
    } satisfies ErrorResponse,
    { status: 400, headers },
  );
}
