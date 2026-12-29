"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";

import { type UploadState } from "@/components/file-upload";
import { inngest } from "@/inngest/client";
import { REVIEW_DECISIONS } from "@/inngest/events";
import {
  CHAT_REQUESTS_PER_HOUR,
  chatRequestsLeft,
  clientIp,
  takeChatRequest,
} from "@/lib/chat-access";
import { INGEST_CALLS } from "@/lib/documents";
import { MAX_FILE_BYTES, MEDIA_TYPES, type MediaType } from "@/lib/extract";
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
const TRACE = { tenant: "admin", name: "inbox", prompt: "none" };

/**
 * Server Action behind the inbox's upload (a FileUpload with `multiple`), open to any
 * caller until sign-in exists. It checks 1 to 10 files under `documents`, each a PDF,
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
    return { error: "Choose PDFs or images of the documents." };
  }
  if (files.length > MAX_UPLOAD_FILES) {
    return {
      error: `Choose at most ${MAX_UPLOAD_FILES} files at once, not ${files.length}.`,
    };
  }
  const typed: { file: File; mediaType: MediaType }[] = [];
  for (const file of files) {
    const mediaType = file.type.split(";")[0]!.trim().toLowerCase();
    if (!(MEDIA_TYPES as readonly string[]).includes(mediaType)) {
      return {
        error: `${file.name} isn't a PDF or a PNG, JPEG or WebP image.`,
      };
    }
    const limit = MAX_FILE_BYTES[mediaType as MediaType];
    if (file.size > limit) {
      return {
        error: `${file.name} is over ${limit / 1024 / 1024} MB.`,
      };
    }
    typed.push({ file, mediaType: mediaType as MediaType });
  }

  const turns = typed.length * INGEST_CALLS;
  const limited = {
    error: `Each document takes ${INGEST_CALLS} of your ${CHAT_REQUESTS_PER_HOUR} hourly turns with ${customer.assistant}, shared with the chat, and ${typed.length === 1 ? "this one needs" : `these ${typed.length} need`} ${turns}. Try fewer, or again later.`,
  };
  try {
    const ip = clientIp(await headers());
    if ((await chatRequestsLeft(ip)) < turns) return limited;
    for (let turn = 0; turn < turns; turn += 1) {
      if (!(await takeChatRequest(ip)).allowed) return limited;
    }
  } catch (error) {
    console.error(
      `uploadDocuments: the request limit can't be checked: ${error}`,
    );
    return { error: "Uploading documents isn't available right now." };
  }

  const received: InboxItem[] = [];
  try {
    for (const { file, mediaType } of typed) {
      received.push(
        await receive({
          name: file.name,
          mediaType,
          bytes: new Uint8Array(await file.arrayBuffer()),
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
 * reminders run as they do every morning, then refreshes the page. It calls no model,
 * so it is open until sign-in exists, like the rest of /admin.
 */
export async function runReminders(): Promise<ReviewState> {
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
