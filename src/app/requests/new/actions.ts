"use server";

import { requireUser } from "@/lib/require-user";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";

import { type UploadState } from "@/components/file-upload";
import { track } from "@/lib/analytics";
import { ModelError, modelFor } from "@/lib/routing";
import {
  CHAT_REQUESTS_PER_HOUR,
  clientIp,
  takeChatRequest,
} from "@/lib/chat-access";
import { ingest, INGEST_CALLS } from "@/lib/documents";
import {
  ExtractError,
  MAX_FILE_BYTES,
  MEDIA_TYPES,
  type MediaType,
} from "@/lib/extract";
import { type WorkRequest } from "@/lib/request-model";
import { createRequest, NewRequestSchema } from "@/lib/requests";
import { withTrace } from "@/lib/tracing";
import { visitorCaller } from "@/lib/visitor";
import { customer } from "@/lib/customer";

const FIELDS = ["title", "details", "team", "priority"] as const;

type Field = (typeof FIELDS)[number];

/**
 * What the form shows after a failed submit: errors per field, what was typed, and an
 * error for the whole form when a valid request couldn't be saved.
 */
export type RequestFormState = {
  errors: Partial<Record<Field, string[]>>;
  values: Record<Field, string>;
  formError?: string;
};

/**
 * Server Action for the intake form. Validates the submitted fields with
 * NewRequestSchema: on failure it returns the field errors (and the submitted values,
 * so the form keeps them); on success it stores the request and redirects to the list.
 * A request that can't be stored returns the values with a formError instead.
 */
export async function submitRequest(
  _previous: RequestFormState,
  formData: FormData,
): Promise<RequestFormState> {
  await requireUser("employee");
  const values = Object.fromEntries(
    FIELDS.map((field) => [field, String(formData.get(field) ?? "")]),
  ) as Record<Field, string>;

  const result = NewRequestSchema.safeParse({
    ...values,
    // An unselected priority falls back to the schema's default.
    priority: values.priority || undefined,
  });

  if (!result.success) {
    return { errors: z.flattenError(result.error).fieldErrors, values };
  }

  let request: WorkRequest;
  try {
    request = await createRequest(result.data);
  } catch (error) {
    console.error(`submitRequest: the request couldn't be saved: ${error}`);
    return {
      errors: {},
      values,
      formError: "The request couldn't be saved. Try again.",
    };
  }
  await track("request_submitted", {
    requestId: request.id,
    team: request.team,
    priority: request.priority,
  });
  // redirect() throws to end the action, so it must stay outside any try/catch.
  redirect("/requests");
}

const LIMIT_MESSAGE = `Filing a document takes ${INGEST_CALLS} of your ${CHAT_REQUESTS_PER_HOUR} hourly turns with ${customer.assistant}, shared with the chat. Try again later.`;

/**
 * Server Action behind "File it from a document" (DocumentUpload, through
 * useActionState), for an employee or above. It reads the file under
 * `document`, checks its type (a PDF, PNG, JPEG or WebP) and size before reading a byte, takes the 2 hourly turns the 2 model calls
 * cost, and ingests it on the small model: classified, extracted, filed as the request
 * toRequest makes, with the record kept under Documents. Then it records
 * request_submitted with `channel: "document"` and redirects to the new request. Any
 * failure answers with an error to show instead, and stores nothing.
 */
export async function submitDocument(
  state: UploadState,
  formData: FormData,
): Promise<UploadState> {
  await requireUser("employee");
  return withTrace(
    {
      caller: await visitorCaller(),
      name: "documents",
      prompt: "documents-v1",
    },
    () => fileDocument(state, formData),
  );
}

async function fileDocument(
  _state: UploadState,
  formData: FormData,
): Promise<UploadState> {
  const file = formData.get("document");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Choose a PDF or an image of the document." };
  }
  const mediaType = file.type.split(";")[0]!.trim().toLowerCase();
  if (!(MEDIA_TYPES as readonly string[]).includes(mediaType)) {
    return {
      error: `${customer.assistant} reads a PDF or a PNG, JPEG or WebP image. Choose one of those.`,
    };
  }
  const limit = MAX_FILE_BYTES[mediaType as MediaType];
  if (file.size > limit) {
    return {
      error: `That file is over ${limit / 1024 / 1024} MB. Choose a smaller one.`,
    };
  }

  let filed: WorkRequest;
  try {
    // The model first: without one, no turn is spent on a document nothing can read.
    const model = modelFor("extract");
    const ip = clientIp(await headers());
    if (!(await takeChatRequest(ip, { turns: INGEST_CALLS })).allowed) {
      return { error: LIMIT_MESSAGE };
    }
    const { request } = await ingest(
      {
        kind: "file",
        data: new Uint8Array(await file.arrayBuffer()),
        mediaType: mediaType as MediaType,
      },
      file.name,
      model,
    );
    filed = request;
  } catch (error) {
    if (error instanceof ExtractError) {
      console.error(`submitDocument: ${error.message}`);
      return {
        error: `${customer.assistant} couldn't read that document. Try a clearer copy, or fill in the form.`,
      };
    }
    if (error instanceof ModelError) {
      console.error(`submitDocument: ${error.message}`);
      return { error: `${customer.assistant} can't read documents right now.` };
    }
    console.error(`submitDocument: ${error}`);
    return {
      error: `${customer.assistant} couldn't file the document. Try again.`,
    };
  }
  // The request is filed: a failure to record it in analytics mustn't say otherwise.
  try {
    await track("request_submitted", {
      requestId: filed.id,
      team: filed.team,
      priority: filed.priority,
      channel: "document",
    });
  } catch (error) {
    console.error(`submitDocument: request_submitted not recorded: ${error}`);
  }
  // redirect() throws to end the action, so it must stay outside any try/catch.
  redirect(`/requests/${filed.id}`);
}
