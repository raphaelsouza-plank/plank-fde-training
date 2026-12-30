"use server";

import { headers } from "next/headers";
import { z } from "zod";

import { clientIp, takeChatRequest } from "@/lib/chat-access";
import { customer } from "@/lib/customer";
import { requireUser } from "@/lib/require-user";
import { modelFor } from "@/lib/routing";
import {
  ask,
  MAX_QUESTION_LENGTH,
  type SheetAnswer,
} from "@/lib/sheet-questions";
import { loadSheet } from "@/lib/sheets";
import { runAs } from "@/lib/tool";
import { withTrace } from "@/lib/tracing";
import { visitorCaller } from "@/lib/visitor";

export type QuestionState = {
  question: string;
  answer: SheetAnswer | null;
  error: string | null;
};

const QuestionSchema = z
  .string()
  .trim()
  .min(1, "Ask a question.")
  .max(
    MAX_QUESTION_LENGTH,
    `Keep the question under ${MAX_QUESTION_LENGTH} characters.`,
  );

const LIMIT_MESSAGE = `You reached the hourly limit for ${customer.assistant}. Try again later.`;

/**
 * Server Action behind a sheet's question box, bound to the sheet's id: for anyone
 * signed in, one turn of the hourly budget the chat counts, then `ask` on the sheet read
 * again from its file, on the analyze route, with the caller's role on every query.
 */
export async function askSheet(
  sheetId: string,
  _state: QuestionState,
  formData: FormData,
): Promise<QuestionState> {
  const user = await requireUser("viewer");
  const raw = formData.get("question");
  const parsed = QuestionSchema.safeParse(typeof raw === "string" ? raw : "");
  const question = typeof raw === "string" ? raw : "";
  if (!parsed.success) {
    return { question, answer: null, error: parsed.error.issues[0]!.message };
  }
  try {
    const sheet = await loadSheet(sheetId);
    if (!sheet) {
      return { question, answer: null, error: "This sheet is gone." };
    }
    if (!(await takeChatRequest(clientIp(await headers()))).allowed) {
      return { question, answer: null, error: LIMIT_MESSAGE };
    }
    const answer = await withTrace(
      {
        caller: await visitorCaller(),
        name: "sheets",
        prompt: "sheet-question-v1",
      },
      () =>
        runAs(user.role, () => ask(sheet, parsed.data, modelFor("analyze"))),
    );
    return { question: parsed.data, answer, error: null };
  } catch (error) {
    console.error(`askSheet: ${error}`);
    return {
      question,
      answer: null,
      error: `${customer.assistant} couldn't answer. Try again.`,
    };
  }
}
