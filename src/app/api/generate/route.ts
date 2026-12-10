import type { Spec } from "@json-render/core";

import { catalog } from "@/lib/catalog";
import { ChatModelError, chatModel } from "@/lib/chat";
import {
  CHAT_REQUESTS_PER_HOUR,
  checkChatAccess,
  clientIp,
  takeChatRequest,
} from "@/lib/chat-access";
import { streamView } from "@/lib/generate";
import { readBody } from "@/lib/http";
import { requestSummary } from "@/lib/requests";

import { MAX_BODY_BYTES, PostRequestSchema, type ErrorResponse } from "./types";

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

  const { prompt, currentSpec } = input.data;
  if (currentSpec && !catalog.validate(currentSpec).success) {
    return invalid([
      {
        code: "invalid_spec",
        message: "The current page doesn't match WorkBot's components.",
        path: ["currentSpec"],
      },
    ]);
  }

  let model;
  try {
    model = chatModel();
  } catch (error) {
    if (!(error instanceof ChatModelError)) throw error;
    console.error(`/api/generate: ${error.message}`);
    return unavailable();
  }

  let summary;
  try {
    summary = await requestSummary();
  } catch (error) {
    console.error(`/api/generate: the requests can't be read: ${error}`);
    return unavailable();
  }

  // Counted only now, so a request turned away above doesn't use up the caller's hour.
  let quota;
  try {
    quota = await takeChatRequest(clientIp(request.headers));
  } catch (error) {
    console.error(
      `/api/generate: the request limit can't be checked: ${error}`,
    );
    return unavailable();
  }
  if (!quota.allowed) {
    return Response.json(
      {
        error: `At most ${CHAT_REQUESTS_PER_HOUR} chat requests an hour; try again later.`,
        issues: [],
      } satisfies ErrorResponse,
      {
        status: 429,
        headers: { ...headers, "Retry-After": String(quota.retryAfterSeconds) },
      },
    );
  }

  return streamView({
    model,
    summary,
    prompt,
    currentSpec: currentSpec as Spec | undefined,
    headers,
    signal: request.signal,
  });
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
