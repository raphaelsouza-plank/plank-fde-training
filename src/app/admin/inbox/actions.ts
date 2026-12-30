"use server";

import { requireUser } from "@/lib/require-user";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";

import { type UploadState } from "@/components/file-upload";
import { inngest } from "@/inngest/client";
import { REVIEW_DECISIONS } from "@/inngest/events";
import {
  CHAT_REQUESTS_PER_HOUR,
  clientIp,
  takeChatRequest,
} from "@/lib/chat-access";
import { INGEST_CALLS } from "@/lib/documents";
import { type MediaType } from "@/lib/extract";
import { ACCEPTED_LIST, acceptFile, MAX_UPLOAD_BYTES } from "@/lib/files";
import {
  deleteItem,
  getItem,
  INBOX_UPLOADER,
  MAX_UPLOAD_FILES,
  receive,
  type InboxItem,
} from "@/lib/inbox";
import { withTrace } from "@/lib/tracing";
import { customer } from "@/lib/customer";

/** Admin actions are traced as admin; none of them calls a model itself. */
const TRACE = { caller: "admin", name: "inbox", prompt: "none" };

/**
 * Server Action behind the inbox's upload (a FileUpload with `multiple`), for an
 * employee or above. It checks 1 to 10 files under `documents`, each a PDF,
 * PNG, JPEG or WebP within its size limit, before reading any; then, since each file's
 * run makes INGEST_CALLS (2) model calls, takes that many of the client IP's hourly
 * turns per file, shared with the chat, as /api/documents does (refused, with nothing
 * taken or kept, when fewer are left or they can't be checked; so at most 5 files an
 * hour). The turns stay spent if the send then fails, as on the other routes. It keeps
 * each in the inbox (uploaded by "admin"), and sends one document/received event
 * for each with a single inngest.send. It returns before any model call: the runs read
 * the documents. When the send fails, the rows are deleted and the error shown, so no
 * upload is left that the engine never heard of.
 */
export async function uploadDocuments(
  state: UploadState,
  formData: FormData,
): Promise<UploadState> {
  await requireUser("employee");
  return withTrace(TRACE, () => upload(state, formData));
}

async function upload(
  _state: UploadState,
  formData: FormData,
): Promise<UploadState> {
  const files = formData
    .getAll("documents")
    .filter((file): file is File => file instanceof File && file.size > 0);
  if (files.length === 0) {
    return { error: `Choose the documents: ${ACCEPTED_LIST}.` };
  }
  if (files.length > MAX_UPLOAD_FILES) {
    return {
      error: `Choose at most ${MAX_UPLOAD_FILES} files at once, not ${files.length}.`,
    };
  }
  // Every file's type comes from its bytes, never its name or the type sent with it, and
  // all are checked before a turn is taken or a row is stored.
  const typed: { file: File; bytes: Uint8Array; mediaType: MediaType }[] = [];
  for (const file of files) {
    if (file.size > MAX_UPLOAD_BYTES) {
      return {
        error: `${file.name} is over ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`,
      };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const accepted = acceptFile(bytes);
    if ("error" in accepted)
      return { error: `${file.name}: ${accepted.error}` };
    typed.push({ file, bytes, mediaType: accepted.mediaType });
  }

  const turns = typed.length * INGEST_CALLS;
  try {
    if (
      !(await takeChatRequest(clientIp(await headers()), { turns })).allowed
    ) {
      return {
        error: `Each document takes ${INGEST_CALLS} of your ${CHAT_REQUESTS_PER_HOUR} hourly turns with ${customer.assistant}, shared with the chat, and ${typed.length} file(s) need ${turns}. Try fewer, or again later.`,
      };
    }
  } catch (error) {
    console.error(
      `uploadDocuments: the request limit can't be checked: ${error}`,
    );
    return { error: "Uploading documents isn't available right now." };
  }

  const received: InboxItem[] = [];
  try {
    for (const { file, bytes, mediaType } of typed) {
      received.push(
        await receive({
          name: file.name,
          mediaType,
          bytes,
          uploadedBy: INBOX_UPLOADER,
        }),
      );
    }
    await inngest.send(
      received.map((item) => ({
        name: "document/received",
        data: { id: item.id },
      })),
    );
  } catch (error) {
    // None kept: the workflow would never hear of them.
    for (const item of received) await deleteItem(item.id).catch(() => false);
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`uploadDocuments: ${reason}`);
    return {
      error: `The documents couldn't be sent for reading, so none were kept: ${reason}`,
    };
  }
  refresh();
  return { error: null };
}

const ReviewSchema = z.object({
  id: z.uuid(),
  decision: z.enum(REVIEW_DECISIONS),
});

/** What a review button shows after a click: an error, or nothing. */
export type ReviewState = { error: string | null };

/**
 * Server Action behind Approve and Reject on a waiting row, bound to its id and the
 * decision. Both are checked with Zod first, since an event is an input like any other,
 * and the row must still await review; then it sends document/reviewed (no corrections)
 * and refreshes the page. The run files or rejects the document.
 */
export async function review(
  id: string,
  decision: string,
): Promise<ReviewState> {
  await requireUser("employee");
  return withTrace(TRACE, () => decide(id, decision));
}

async function decide(id: string, decision: string): Promise<ReviewState> {
  const input = ReviewSchema.safeParse({ id, decision });
  if (!input.success)
    return { error: `That isn't a review ${customer.assistant} knows.` };
  const item = await getItem(input.data.id);
  if (item?.status !== "awaiting_review") {
    return { error: "This document isn't waiting for a review anymore." };
  }
  try {
    await inngest.send({
      name: "document/reviewed",
      data: { id: item.id, decision: input.data.decision, corrected: {} },
    });
  } catch (error) {
    console.error(`review: ${error}`);
    return { error: "The review couldn't be sent. Try again." };
  }
  refresh();
  return { error: null };
}

/**
 * Server Action behind "Run the reminders now": sends reminders/requested, so the
 * reminders run as they do every morning, then refreshes the page. For an employee or
 * above; it calls no model.
 */
export async function runReminders(): Promise<ReviewState> {
  await requireUser("employee");
  return withTrace(TRACE, async () => {
    try {
      await inngest.send({ name: "reminders/requested", data: {} });
    } catch (error) {
      console.error(`runReminders: ${error}`);
      return { error: "The reminders couldn't be started. Try again." };
    }
    refresh();
    return { error: null };
  });
}
