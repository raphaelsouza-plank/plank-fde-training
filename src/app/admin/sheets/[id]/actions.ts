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
 * Server Action behind a sheet's question box, for the sheet its `sheet` field names
 * (a field, not a bound argument: a bound action under useActionState sends Next's
 * render into a loop when the form is posted without JavaScript). For anyone
 * signed in, one turn of the hourly budget the chat counts, then `ask` on the sheet read
 * again from its file, on the analyze route, with the caller's role on every query.
 */
export async function askSheet(
  _state: QuestionState,
  formData: FormData,
): Promise<QuestionState> {
  const user = await requireUser("viewer");
  const raw = formData.get("question");
  const question = typeof raw === "string" ? raw : "";
  const fail = (error: string): QuestionState => ({
    question,
    answer: null,
    error,
  });
  const parsed = QuestionSchema.safeParse(question);
  if (!parsed.success) return fail(parsed.error.issues[0]!.message);
  try {
    const id = formData.get("sheet");
    const sheet = await loadSheet(typeof id === "string" ? id : "");
    if (!sheet) return fail("This sheet is gone.");
    if (!(await takeChatRequest(clientIp(await headers()))).allowed) {
      return fail(LIMIT_MESSAGE);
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
    return fail(`${customer.assistant} couldn't answer. Try again.`);
  }
}
