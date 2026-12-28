"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";

import { type KeyedUploadState } from "@/components/keyed-file-upload";
import { inngest } from "@/inngest/client";
import { REVIEW_DECISIONS } from "@/inngest/events";
import { checkChatAccess, clientIp, takeChatRequest } from "@/lib/chat-access";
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

/** Admin actions are traced as admin; none of them calls a model today. */
const TRACE = { tenant: "admin", name: "inbox", prompt: "none" };

/**
 * Server Action behind the inbox's upload (a KeyedFileUpload with `multiple`). It needs
 * the chat's access key, sent by the page under `key` (a wrong one costs a turn); with
 * it, uploads don't count against the hourly turns. It checks 1 to 10 files under
 * `documents`, each a PDF, PNG, JPEG or WebP within its size limit, before reading any;
 * keeps each in the inbox (uploaded by "admin"), and sends one document/received event
 * for each with a single inngest.send. It returns before any model call: the runs read
 * the documents. When the send fails, the rows are deleted and the error shown, so no
 * upload is left that the engine never heard of.
 */
export async function uploadDocuments(
  state: KeyedUploadState,
  formData: FormData,
): Promise<KeyedUploadState> {
  return withTrace(TRACE, () => upload(state, formData));
}

async function upload(
  _state: KeyedUploadState,
  formData: FormData,
): Promise<KeyedUploadState> {
  const key = formData.get("key");
  const access = checkChatAccess(
    typeof key === "string" && key ? `Bearer ${key}` : null,
  );
  if (access === "unconfigured") {
    console.error(
      "uploadDocuments: CHAT_API_SECRET is not set; refusing outside development.",
    );
    return { error: "Uploading documents isn't available here." };
  }
  if (access === "unauthorized") {
    try {
      // A wrong key counts, so keys can't be guessed without limit.
      await takeChatRequest(clientIp(await headers()));
    } catch (error) {
      console.error(
        `uploadDocuments: the request limit can't be checked: ${error}`,
      );
    }
    return {
      error: "Enter the chat's access key below, then choose the files again.",
      needsKey: true,
    };
  }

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

/** What "Run the reminders now" shows: an error, and whether the key is needed. */
export type RemindersState = ReviewState & { needsKey?: boolean };

/**
 * Server Action behind "Run the reminders now": with the chat's access key (sent by the
 * page; a wrong one costs a turn), sends reminders/requested, so the reminders run as
 * they do every morning, then refreshes the page.
 */
export async function runReminders(key: string): Promise<RemindersState> {
  return withTrace(TRACE, () => remind(key));
}

async function remind(key: string): Promise<RemindersState> {
  const access = checkChatAccess(key ? `Bearer ${key}` : null);
  if (access === "unconfigured") {
    console.error(
      "runReminders: CHAT_API_SECRET is not set; refusing outside development.",
    );
    return { error: "Running the reminders isn't available here." };
  }
  if (access === "unauthorized") {
    try {
      await takeChatRequest(clientIp(await headers()));
    } catch (error) {
      console.error(
        `runReminders: the request limit can't be checked: ${error}`,
      );
    }
    return {
      error: "Enter the chat's access key below, then run the reminders again.",
      needsKey: true,
    };
  }
  try {
    await inngest.send({ name: "reminders/requested", data: {} });
  } catch (error) {
    console.error(`runReminders: ${error}`);
    return { error: "The reminders couldn't be started. Try again." };
  }
  refresh();
  return { error: null };
}
