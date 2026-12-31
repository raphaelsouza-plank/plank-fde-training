import "server-only";

import type { LanguageModel, ToolSet, UIMessage } from "ai";

import { answerChat, streamChat } from "./chat.ts";
import { chatSummary, keepChatSummary } from "./chat-summary.ts";
import { compact } from "./context.ts";
import { chatMemoryNote } from "./memory.ts";
import { promptOf, SYSTEM_PROMPT_NAME } from "./prompts.ts";
import { modelFor } from "./routing.ts";
import { SYSTEM_PROMPT } from "./system-prompt.ts";
import { withTrace } from "./tracing.ts";

/**
 * One turn of the assistant, the same on every channel: `prepare` builds it, then the
 * web streams it (`stream`) and a channel that sends its answer in one piece waits for
 * it (`answer`). The turn holds, in order, the versioned system prompt (`promptOf`,
 * pinned for the chat), first so the provider can cache it; what is known about the
 * person (their memory note); and the conversation trimmed to the context budget
 * (`compact`), the left-out part summarized.
 */

export type Turn = {
  model: LanguageModel;
  tools: ToolSet;
  /** The system prompt's text, and its label for the traces (workbot/system@2). */
  system: string;
  label: string;
  memoryNote: string;
  /** The conversation as it stands, whole: what the channel keeps once it is answered. */
  conversation: UIMessage[];
  /** The conversation trimmed to the context budget: what the model reads. */
  messages: UIMessage[];
  summary: string | null;
};

/** The system prompt or the person's memory note couldn't be read: no turn. */
export class TurnUnavailable extends Error {
  override name = "TurnUnavailable";
}

/**
 * The turn that answers `messages` in chat `chatId`. With a person (`owner`), their
 * memory note and the chat's last summary are read, and a new summary kept; without
 * one, neither. A prompt or note that can't be read throws TurnUnavailable, since going
 * on without either would change the chat's instructions mid-chat.
 */
export async function prepare(options: {
  model: LanguageModel;
  tools: ToolSet;
  /** The conversation, or its read: awaited beside the prompt and the note. */
  messages: UIMessage[] | Promise<UIMessage[]>;
  chatId: string;
  /** Who the traces and the prompt's A/B split count the call for. */
  caller: string;
  /** Whose memory and summaries the turn reads and keeps, if anyone's. */
  owner: string | undefined;
}): Promise<Turn> {
  const unreadable = (what: string) => (error: unknown) => {
    console.error(`The chat's ${what} can't be read: ${error}`);
    return null;
  };
  const [prompt, note, conversation] = await Promise.all([
    promptOf(
      SYSTEM_PROMPT_NAME,
      options.caller,
      SYSTEM_PROMPT,
      options.chatId,
    ).catch(unreadable("system prompt")),
    options.owner
      ? chatMemoryNote(options.owner, options.chatId).catch(
          unreadable("memory note"),
        )
      : "",
    Promise.resolve(options.messages).catch(unreadable("conversation")),
  ]);
  if (prompt === null || note === null || conversation === null) {
    throw new TurnUnavailable(
      "The chat's prompt, memory note or conversation can't be read.",
    );
  }

  // A long chat: the first message and the newest that fit, and a summary of the rest
  // from the small model, building on the chat's last summary (kept only for a person).
  // Its call is traced under the prompt's version, as the reply's are.
  const history = await withTrace(
    { caller: options.caller, name: "chat", prompt: prompt.label },
    () =>
      compact(conversation, () => modelFor("summarize"), {
        previous: options.owner
          ? chatSummary(options.owner, options.chatId)
          : undefined,
        onError: (error) =>
          console.error(`The conversation can't be summarized: ${error}`),
      }),
  );
  if (options.owner && history.summary) {
    keepChatSummary(options.owner, options.chatId, history.summary);
  }

  return {
    model: options.model,
    tools: options.tools,
    system: prompt.text,
    label: prompt.label,
    memoryNote: note,
    conversation,
    messages: history.messages,
    summary: history.summary?.text ?? null,
  };
}

/** The turn streamed to the web chat, as a UI message stream response. */
export function stream(
  turn: Turn,
  options: {
    onEnd?: (reply: UIMessage, aborted: boolean) => void;
    headers?: HeadersInit;
    signal?: AbortSignal;
  },
): Promise<Response> {
  return streamChat({ ...turn, ...options });
}

/** The turn's reply, waited for whole, for a channel that sends its answer in one piece. */
export function answer(turn: Turn, signal?: AbortSignal): Promise<string> {
  return answerChat({ ...turn, signal });
}
