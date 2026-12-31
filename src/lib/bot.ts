import "server-only";

import { createSlackAdapter } from "@chat-adapter/slack";
import { Card, CardText, Chat, type Message, type Thread } from "chat";

import { receive, type Answer } from "./channels.ts";
import { chatState, takeTurn } from "./chat-state.ts";
import { config } from "./config.ts";
import { customer } from "./customer.ts";

/**
 * The assistant on Slack, through the Chat SDK. A mention in a channel starts a thread
 * the bot follows (a subscription in its state, src/lib/chat-state.ts), and every later
 * message in it is answered there. The thread is the conversation: each person in it
 * keeps their own (`threadConversation` in src/lib/channels.ts), as the WorkBot account
 * their Slack id is linked to, with that account's role and memory, or as a person of
 * their own (`slack:<id>`) with the tools for customers. A reply that used tools goes as
 * a card that names them.
 *
 * Each Slack user gets at most SLACK_TURNS_PER_HOUR answers an hour, counted in the
 * database; past it, TRY_LATER and no model call. Messages that arrive while a thread's
 * reply is still being written wait in its queue ("queue"): the latest is answered next.
 */

/** Answers a Slack user may get in an hour. */
export const SLACK_TURNS_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;

/** What a Slack user past the hour's answers is told. */
export const TRY_LATER = `That's ${SLACK_TURNS_PER_HOUR} answers this hour: try again later.`;
/** What a mention with nothing to answer gets. */
export const ASK_SOMETHING =
  "Ask me something, and I'll answer in this thread.";
/** What a person is told when the answer couldn't be made. */
export const UNAVAILABLE = "I can't answer right now. Try again in a minute.";

/** The bot, made on first use, or null when no Slack app is configured. */
let made: Chat | null = null;

export function slackBot(): Chat | null {
  const slack = config.slack;
  if (!slack) return null;
  made ??= makeBot(slack);
  return made;
}

function makeBot(slack: NonNullable<typeof config.slack>): Chat {
  const bot = new Chat({
    userName: customer.assistant,
    adapters: {
      slack: createSlackAdapter({
        botToken: slack.botToken,
        signingSecret: slack.signingSecret,
        apiUrl: `${slack.apiUrl}/api/`,
        userName: customer.assistant,
        // Slack's client retries for minutes by default; a webhook can't wait that
        // long (Slack gives up on a URL check after 3 seconds), so it tries twice more
        // within about a second, and a call gives up after 10 seconds.
        webClientOptions: {
          retryConfig: {
            retries: 2,
            factor: 2,
            minTimeout: 200,
            maxTimeout: 800,
          },
          timeout: 10_000,
        },
      }),
    },
    state: chatState,
    concurrency: "queue",
    logger: "warn",
  });
  bot.onNewMention(answerIn);
  bot.onSubscribedMessage(answerIn);
  return bot;
}

/**
 * Answers a person's `message` in `thread`, which it follows from then on: following
 * again keeps a thread in use from being forgotten as idle. Another bot or app is
 * never answered, so two bots in one thread can't answer each other forever. A turn is
 * taken for each message answered, whether or not the answer then succeeds, and a
 * thread is followed only once its turn is allowed.
 */
async function answerIn(thread: Thread, message: Message): Promise<void> {
  if (message.author.isBot) return;
  const text = withoutMentions(message.text);
  if (!text) {
    await thread.post(ASK_SOMETHING);
    return;
  }
  const user = message.author.userId;
  if (!(await takeTurn(`slack-turns:${user}`, SLACK_TURNS_PER_HOUR, HOUR_MS))) {
    await thread.post(TRY_LATER);
    return;
  }
  await thread.subscribe();
  let answer: Answer | null;
  try {
    answer = await receive("slack", user, text, thread.id);
  } catch (error) {
    console.error(`A Slack message can't be answered: ${error}`);
    await thread.post(UNAVAILABLE);
    return;
  }
  if (!answer?.reply.trim()) return;
  await thread.post(answer.tools.length ? toolCard(answer) : answer.reply);
}

/** The text without the mentions that lead it (the bot's own, in a mention). */
export function withoutMentions(text: string): string {
  return text.replace(/^(\s*<?@[^\s>]+>?)+/, "").trim();
}

/** A reply that used tools: the reply, then the tools it used, by name. */
export function toolCard(answer: Pick<Answer, "reply" | "tools">) {
  return Card({
    children: [
      CardText(answer.reply),
      CardText(`Used: ${answer.tools.join(", ")}`, { style: "muted" }),
    ],
  });
}
