"use server";

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";

import { STATUSES } from "@/lib/request-model";
import { track } from "@/lib/analytics";
import { ChatModelError, chatModel } from "@/lib/chat";
import { clientIp, takeChatRequest } from "@/lib/chat-access";
import { getRecording, saveRecording } from "@/lib/recordings";
import { getRequest, updateRequest } from "@/lib/requests";
import {
  askRecording,
  describeFrames,
  duration,
  extractFrames,
  summarize,
  VideoError,
} from "@/lib/video";

// Bound arguments are sent back by the browser, so they are untrusted input.
const ChangeStatusSchema = z.object({
  id: z.uuid(),
  status: z.enum(STATUSES),
});

/**
 * Server Action behind each status button on the detail page, bound to a request id
 * and the new status. Updates the request, then refreshes the page so it shows the new
 * status. Invalid input or an unknown id changes nothing.
 */
export async function changeStatus(id: string, status: string): Promise<void> {
  const input = ChangeStatusSchema.safeParse({ id, status });
  if (!input.success) return;

  const before = await getRequest(input.data.id);
  const updated = await updateRequest(input.data.id, {
    status: input.data.status,
  });
  if (!updated) return;

  await track("request_status_changed", {
    requestId: updated.id,
    team: updated.team,
    priority: updated.priority,
    previousStatus: before?.status ?? null,
    status: updated.status,
  });
  refresh();
}

/** The largest recording an upload may be, the same as next.config.ts's bodySizeLimit. */
const MAX_RECORDING_BYTES = 50 * 1024 * 1024;
/** The longest name kept for a recording. */
const NAME_MAX_LENGTH = 200;
/** The longest question about a recording. */
const QUESTION_MAX_LENGTH = 500;

/** What the upload form shows after an attempt: an error, or nothing. */
export type AttachState = { error: string | null };

/** What the question box shows: the last question and its answer, or an error. */
export type AskState = {
  question: string;
  answer: string | null;
  error: string | null;
};

const LIMIT_MESSAGE =
  "You reached the hourly limit for WorkBot. Try again later.";

/** The hour's budget for this caller, shared with the chat: one per attach or question. */
async function takeTurn(): Promise<boolean> {
  const quota = await takeChatRequest(clientIp(await headers()));
  return quota.allowed;
}

/**
 * Server Action behind "Attach a recording", bound to a request id (useActionState). It
 * writes the uploaded file to a temporary directory, where ffmpeg reads it: the frames
 * (one every 2 seconds, at most 90) and the length. The small model describes the frames
 * and writes the timeline; the row keeps only those, and a finally block removes the
 * directory, so the video itself is never stored. Then it records recording_attached
 * with the request id and the seconds, and refreshes the page. Each attach counts against
 * the caller's hourly budget, shared with the chat, before the file is written or read.
 * It answers with an error instead:
 * for an unknown request, a missing, empty or over-50 MB file, a used-up budget, a server
 * without ffmpeg (Vercel has none), or a file ffmpeg can't read.
 */
export async function attachRecording(
  id: string,
  _state: AttachState,
  formData: FormData,
): Promise<AttachState> {
  if (!z.uuid().safeParse(id).success || !(await getRequest(id))) {
    return { error: "This request no longer exists." };
  }
  const file = formData.get("recording");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Choose a recording to attach." };
  }
  if (file.size > MAX_RECORDING_BYTES) {
    return { error: "That recording is over 50 MB. Attach a shorter one." };
  }
  // Counted before anything is written or ffmpeg runs, so a caller over the budget
  // can't make the server store and decode files either.
  if (!(await takeTurn())) return { error: LIMIT_MESSAGE };

  const dir = await mkdtemp(join(tmpdir(), "workbot-recording-"));
  try {
    // Only the extension comes from the caller's file name, for ffmpeg's format guess.
    const extension = extname(file.name)
      .toLowerCase()
      .replace(/[^.a-z0-9]/g, "")
      .slice(0, 8);
    const path = join(dir, `recording${extension}`);
    await writeFile(path, Buffer.from(await file.arrayBuffer()));

    const frames = await extractFrames(path);
    if (frames.length === 0) {
      return { error: "No pictures could be read from that file." };
    }
    const seconds = await duration(path);

    const model = chatModel("small");
    const scenes = await describeFrames(frames, model);
    const summary = await summarize(scenes, model);
    await saveRecording({
      requestId: id,
      name: file.name.trim().slice(0, NAME_MAX_LENGTH) || "Recording",
      seconds,
      scenes,
      summary,
    });
    await track("recording_attached", { requestId: id, seconds });
    refresh();
    return { error: null };
  } catch (error) {
    if (error instanceof VideoError) {
      return {
        error: /isn't installed/.test(error.message)
          ? "Recordings can't be read on this server: it has no ffmpeg."
          : "That file couldn't be read as a video.",
      };
    }
    if (error instanceof ChatModelError) {
      console.error(`attachRecording: ${error.message}`);
      return { error: "WorkBot can't read recordings right now." };
    }
    console.error(`attachRecording: ${error}`);
    return { error: "WorkBot couldn't read the recording. Try again." };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const QuestionSchema = z
  .string()
  .trim()
  .min(1, "Ask a question.")
  .max(
    QUESTION_MAX_LENGTH,
    `Ask in ${QUESTION_MAX_LENGTH} characters or fewer.`,
  );

/**
 * Server Action behind a recording's question box, bound to the recording's id
 * (useActionState). It answers from the stored frame notes alone, in one call to the
 * small model, with the time, and returns `{ question, answer }`. Each question counts
 * against the caller's hourly budget, shared with the chat.
 */
export async function askAboutRecording(
  recordingId: string,
  _state: AskState,
  formData: FormData,
): Promise<AskState> {
  const raw = formData.get("question");
  const question = QuestionSchema.safeParse(typeof raw === "string" ? raw : "");
  if (!question.success) {
    return {
      question: typeof raw === "string" ? raw : "",
      answer: null,
      error: question.error.issues[0]!.message,
    };
  }
  const asked = question.data;
  const recording = await getRecording(recordingId);
  if (!recording) {
    return { question: asked, answer: null, error: "This recording is gone." };
  }
  try {
    if (!(await takeTurn())) {
      return { question: asked, answer: null, error: LIMIT_MESSAGE };
    }
    const answer = await askRecording(
      recording.scenes,
      asked,
      chatModel("small"),
    );
    return { question: asked, answer, error: null };
  } catch (error) {
    console.error(`askAboutRecording: ${error}`);
    return {
      question: asked,
      answer: null,
      error: "WorkBot couldn't answer. Try again.",
    };
  }
}
