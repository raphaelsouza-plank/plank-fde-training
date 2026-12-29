/**
 * WorkBot in the terminal: `pnpm chat [--provider anthropic|ollama] [--model <id>]
 * [--effort low|medium|high|xhigh|max] [--temperature <0-2>] [--max-tokens <n>]
 * [--as <user id>]`.
 *
 * Each line you type is sent with the whole conversation and WorkBot's system prompt, and
 * the reply streams back. With `--as <user id>`, a ticket written from here uses that
 * person's own GitHub token when they connected one (`pnpm users connect`), so GitHub
 * shows who asked; otherwise GITHUB_TOKEN. Lines that start with `/` are commands; `/help` lists them.
 * The `chat` script starts Node with `--env-file-if-exists=.env.local`, so the keys come
 * from that file, and with `--conditions=react-server`, so the server-only modules the
 * tools use (config, the database) load. The model gets every tool; each call shows,
 * dimmed, as it happens. Notes go to the same database the app uses, owned by your
 * username.
 */
import { userInfo } from "node:os";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";

import {
  ChatCommands,
  formatToolCall,
  parseChatArgs,
  terminalText,
  PROVIDERS,
} from "../src/lib/chat-commands.ts";
import { Session } from "../src/lib/session.ts";
import { SYSTEM_PROMPT } from "../src/lib/system-prompt.ts";
import { config } from "../src/lib/config.ts";
import { toolsFor } from "../src/lib/tools.ts";
import { aiModel } from "../src/lib/routing.ts";

import { asOperator } from "../src/lib/tool.ts";
import { getUser } from "../src/lib/auth.ts";

// The person at the keyboard holds the deployment's keys: every tool runs as an admin.
asOperator();

let session: Session;
const rl = createInterface({ input: stdin, output: stdout });
// Asks before every real ticket write, one question at a time: a reply can call two
// tools at once, and readline answers one question at a time. The answer line goes
// to the question, never to the chat loop below.
let asking: Promise<unknown> = Promise.resolve();
function confirmWrite(what: string): Promise<boolean> {
  const answer = asking.then(async () => {
    stdout.write(`\n${what}\n`);
    const reply = await rl.question("Write this? (y/N) ");
    return /^y(es)?$/i.test(reply.trim());
  });
  asking = answer.catch(() => {});
  return answer;
}

try {
  const flags = parseChatArgs(process.argv.slice(2));
  const load = Object.hasOwn(PROVIDERS, flags.provider)
    ? PROVIDERS[flags.provider]
    : undefined;
  if (!load) {
    throw new Error(
      `Unknown provider "${flags.provider}". Expected one of: ${Object.keys(PROVIDERS).join(", ")}.`,
    );
  }
  const actingFor = flags.as ? await getUser(flags.as) : null;
  if (flags.as && !actingFor) {
    throw new Error(`No user has the id ${flags.as} (pnpm users list).`);
  }
  if (actingFor) console.log(`Writing tickets as ${actingFor.name}.`);
  session = new Session({
    provider: await load(),
    model: flags.model,
    system: SYSTEM_PROMPT,
    options: {
      effort: flags.effort,
      temperature: flags.temperature,
      maxTokens: flags.maxTokens,
    },
    tools: toolsFor(
      {
        role: "admin",
        noteOwner: userInfo().username,
        githubAs: actingFor?.id,
      },
      confirmWrite,
    ),
  });
} catch (error) {
  console.error(`chat: ${(error as Error).message}`);
  process.exit(1);
}

const commands = new ChatCommands(session, undefined, {
  braveSearchApiKey: config.braveSearchApiKey,
  // /investigate runs on the AI SDK, with the same key as the anthropic provider, on
  // the investigate task's model; aiModel traces it.
  agentModel: (id) => aiModel("anthropic", id),
});
rl.setPrompt("you> ");
// Piped input can end while a reply is still streaming; prompting after that throws.
let closed = false;
rl.on("close", () => {
  closed = true;
});

console.log(
  `WorkBot on ${session.provider.name}/${session.model.id}. Type /help for commands.`,
);
rl.prompt();
for await (const line of rl) {
  if (line.trim()) {
    try {
      const result = await commands.run(line, (text) => stdout.write(text));
      if (result) {
        console.log(result.output);
        if (result.exit) break;
      } else {
        stdout.write("workbot> ");
        // Whether the cursor is at the start of a line, so a tool call gets its own line.
        let atLineStart = false;
        const clean = terminalText();
        await session.send(line, {
          text: (text) => {
            stdout.write(clean(text));
            atLineStart = text.endsWith("\n");
          },
          tool: (call) => {
            stdout.write(`${atLineStart ? "" : "\n"}${formatToolCall(call)}\n`);
            atLineStart = true;
          },
        });
        stdout.write("\n");
      }
    } catch (error) {
      // API errors, an unknown model, Ollama not running: one line, and the chat goes on.
      console.error(`\nerror: ${(error as Error).message}`);
    }
  }
  if (!closed) rl.prompt();
}
rl.close();
