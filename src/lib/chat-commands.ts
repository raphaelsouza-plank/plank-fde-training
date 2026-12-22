/**
 * The terminal chat's flags and `/` commands, kept apart from the readline loop in
 * `cli/chat.ts` so tests can run them with fake providers.
 *
 * Like `providers.ts`, it reads no environment, so plain Node scripts can use it.
 */
import { parseArgs } from "node:util";

import type { LanguageModel } from "ai";
import { z } from "zod";

import { investigate, type Entry } from "./investigate.ts";
import {
  anthropic,
  claudeCli,
  EFFORTS,
  ollama,
  type Provider,
  type ToolCall,
} from "./providers.ts";
import { research } from "./research.ts";
import { modelIdFor } from "./routing.ts";
import { formatCost, type Session } from "./session.ts";

/** Builds each provider by name; async because Ollama lists its models first. */
export type ProviderLoaders = Record<string, () => Promise<Provider>>;

export const PROVIDERS: ProviderLoaders = {
  anthropic: async () => anthropic(),
  ollama: () => ollama(),
  // The Claude CLI on your own subscription: for local use only.
  claude: async () => claudeCli(),
};

const FlagsSchema = z.object({
  provider: z.string().default("anthropic"),
  model: z.string().min(1).optional(),
  effort: z.enum(EFFORTS).optional(),
  // An empty value would coerce to 0, so it must be a non-empty string first.
  temperature: z
    .string()
    .trim()
    .min(1)
    .pipe(z.coerce.number<string>().min(0).max(2))
    .optional(),
  maxTokens: z
    .string()
    .trim()
    .min(1)
    .pipe(z.coerce.number<string>().int().positive())
    .optional(),
});

export type ChatFlags = z.infer<typeof FlagsSchema>;

/** Parses `--provider`, `--model`, `--effort`, `--temperature` and `--max-tokens`. */
export function parseChatArgs(args: string[]): ChatFlags {
  const { values } = parseArgs({
    args,
    options: {
      provider: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
      temperature: { type: "string" },
      "max-tokens": { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const result = FlagsSchema.safeParse({
    provider: values.provider,
    model: values.model,
    effort: values.effort,
    temperature: values.temperature,
    maxTokens: values["max-tokens"],
  });
  if (!result.success) throw new Error(z.prettifyError(result.error));
  return result.data;
}

const DIM = "\u001b[2m";
const UNDIM = "\u001b[22m";
/** Longer inputs and results are cut in the terminal; the model still gets them whole. */
const SHOWN_LENGTH = 160;

/**
 * C0 and C1 control characters other than whitespace: ESC, BEL and the rest that make up
 * terminal escape sequences. Web text in a tool result could otherwise clear the screen,
 * retitle the window or hide text, including the tool-call line itself.
 */
const CONTROL_CHARACTERS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

function shorten(text: string): string {
  const line = text.replace(CONTROL_CHARACTERS, "").replace(/\s+/g, " ").trim();
  return line.length > SHOWN_LENGTH
    ? `${line.slice(0, SHOWN_LENGTH - 1)}…`
    : line;
}

/**
 * One tool call as the terminal shows it, dimmed: the tool, its input and its result,
 * e.g. `↳ calculator {"expression":"1234 * 5678"} → 7006652`.
 */
export function formatToolCall(call: ToolCall): string {
  const input = shorten(JSON.stringify(call.input) ?? "");
  const result = shorten(call.result);
  const name = call.name.replace(CONTROL_CHARACTERS, "");
  return `${DIM}↳ ${name} ${input} ${call.isError ? "✗" : "→"} ${result}${UNDIM}`;
}

/** Dollars as /investigate shows them: to the millionth, as /cost does. */
export const formatDollars = (value: number) => `$${value.toFixed(6)}`;

/**
 * One entry of an investigation's log on one dimmed line: the clock (HH:MM:SS, local
 * time) and the agent, then · and the text for a thought, ⚙ and the call for a tool
 * (input and result cut as `formatToolCall` cuts them, ✗ for a failed one), or ✓ and
 * the outcome, steps and dollars for a finished run.
 */
export function formatEntry(
  entry: Entry,
  clean: (text: string) => string = terminalText(),
): string {
  const clock = entry.at.toTimeString().slice(0, 8);
  const who = `${clock} ${entry.agent.padEnd(9)}`;
  const line = (text: string) =>
    clean(text).replace(CONTROL_CHARACTERS, "").replace(/\s+/g, " ").trim();
  switch (entry.kind) {
    case "thought":
      return `${DIM}${who} · ${line(entry.text)}${UNDIM}`;
    case "tool": {
      const input = shorten(JSON.stringify(entry.input) ?? "");
      const name = entry.name.replace(CONTROL_CHARACTERS, "");
      return `${DIM}${who} ⚙ ${name} ${input} ${entry.failed ? "✗" : "→"} ${shorten(entry.result)}${UNDIM}`;
    }
    case "done":
      return `${DIM}${who} ✓ ${entry.outcome} · ${entry.steps} step${entry.steps === 1 ? "" : "s"} · ${formatDollars(entry.dollars)}${UNDIM}`;
  }
}

/**
 * A filter for model text streaming to the terminal. It drops control characters (all but
 * newline and tab) and whole escape sequences (CSI such as `ESC [2J`, OSC such as a window
 * title, and two-character escapes), even when a sequence is split across pieces, so text
 * that came from a web page can't clear, retitle or rewrite the screen. One filter per
 * stream: it remembers a sequence left open at the end of a piece.
 */
export function terminalText(): (text: string) => string {
  let state: "text" | "escape" | "csi" | "osc" | "oscEscape" = "text";
  return (text) => {
    let out = "";
    for (const character of text) {
      const code = character.codePointAt(0) ?? 0;
      switch (state) {
        case "text":
          if (character === "\u001b") state = "escape";
          else if (code === 0x9b) state = "csi";
          else if (code === 0x9d) state = "osc";
          else if (character === "\n" || character === "\t") out += character;
          else if (code >= 0x20 && (code < 0x7f || code > 0x9f))
            out += character;
          break;
        case "escape":
          // ESC [ starts CSI, ESC ] starts OSC; any other ESC x is two characters long.
          state =
            character === "[" ? "csi" : character === "]" ? "osc" : "text";
          break;
        case "csi":
          // A CSI sequence ends at its final byte, @ to ~.
          if (code >= 0x40 && code <= 0x7e) state = "text";
          break;
        case "osc":
          // An OSC sequence ends at BEL, ST (0x9c) or ESC \.
          if (code === 0x07 || code === 0x9c) state = "text";
          else if (character === "\u001b") state = "oscEscape";
          break;
        case "oscEscape":
          state = character === "\\" ? "text" : "osc";
          break;
      }
    }
    return out;
  };
}

export const HELP = `Commands:
  /model                     list the models of every provider
  /model <provider> [model]  switch provider and model; the conversation continues
  /system                    show the system prompt
  /system <text>             replace the system prompt
  /research <question>       research the policies (and the web, with a Brave key) and
                             answer with numbered citations
  /investigate <question>    an analyst asks a knowledge base specialist, and a web
                             specialist for what the documents don't cover, showing
                             each step, and writes a report with its sources and the
                             cost by agent (anthropic only)
  /cost                      tokens and dollars so far, per model
  /help                      this list
  /exit                      quit
Anything else is sent to the model.`;

/** What a command printed, and whether the chat should end. */
export type CommandResult = { output: string; exit?: boolean };

export class ChatCommands {
  // Plain fields, not constructor parameter properties: Node's type stripping, which runs
  // `cli/chat.ts`, does not support those.
  private readonly session: Session;
  private readonly loaders: ProviderLoaders;
  private readonly loaded = new Map<string, Provider>();

  private readonly braveSearchApiKey: string | null;
  private readonly agentModel: ((modelId: string) => LanguageModel) | null;

  constructor(
    session: Session,
    loaders: ProviderLoaders = PROVIDERS,
    options: {
      braveSearchApiKey?: string | null;
      /** The AI SDK model for an Anthropic model id: /investigate's analyst and specialists. */
      agentModel?: (modelId: string) => LanguageModel;
    } = {},
  ) {
    this.session = session;
    this.loaders = loaders;
    this.braveSearchApiKey = options.braveSearchApiKey ?? null;
    this.agentModel = options.agentModel ?? null;
    this.loaded.set(session.provider.name, session.provider);
  }

  /**
   * The route table's model ids for a chain on the session's provider, only those it
   * offers: an Anthropic session takes them, another provider keeps its own list.
   */
  private routedModels(ids: { large: string; small: string }) {
    const offers = (id: string) =>
      this.session.provider.models.some((model) => model.id === id);
    return {
      large: offers(ids.large) ? ids.large : undefined,
      small: offers(ids.small) ? ids.small : undefined,
    };
  }

  /**
   * Runs `line` when it is a `/` command; returns null for a message to send. Commands
   * that stream, such as /research, write their progress and answer to `write` as they go.
   */
  async run(
    line: string,
    write: (text: string) => void = () => {},
  ): Promise<CommandResult | null> {
    const trimmed = line.trim();
    if (!trimmed.startsWith("/")) return null;
    const [command = "", ...args] = trimmed.split(/\s+/);
    switch (command) {
      case "/model":
        return { output: await this.model(args) };
      case "/system": {
        const text = trimmed.slice("/system".length).trim();
        if (!text) {
          return { output: this.session.system || "(no system prompt)" };
        }
        this.session.system = text;
        return { output: "System prompt replaced." };
      }
      case "/research": {
        const question = trimmed.slice("/research".length).trim();
        if (!question) return { output: "Usage: /research <question>" };
        const clean = terminalText();
        await research(
          question,
          this.session.provider,
          {
            step: (message) => write(`${DIM}· ${message}${UNDIM}\n`),
            text: (delta) => write(clean(delta)),
            // Each call goes into the session, so /cost counts the whole chain.
            spend: (model, usage) => this.session.record(model, usage),
          },
          {
            braveSearchApiKey: this.braveSearchApiKey,
            // On Anthropic, the route table's models: research's for the extract and
            // the report, summarize's for the plan. Other providers keep their list.
            ...this.routedModels({
              large: modelIdFor("research"),
              small: modelIdFor("summarize"),
            }),
          },
        );
        return { output: "" };
      }
      case "/investigate": {
        const question = trimmed.slice("/investigate".length).trim();
        if (!question) return { output: "Usage: /investigate <question>" };
        return { output: await this.investigate(question, write) };
      }
      case "/cost":
        return { output: formatCost(this.session.cost()) };
      case "/help":
        return { output: HELP };
      case "/exit":
        return { output: "Bye.", exit: true };
      default:
        return { output: `Unknown command ${command}. Type /help.` };
    }
  }

  /**
   * Runs an investigation: the analyst on the session's model, the knowledge and web
   * specialists on the provider's small model (the first in its list). Each log entry is
   * written on one line as it happens (`formatEntry`), then the report and a last line
   * with the cost by agent and in all. Each model call goes into the session, so /cost counts the run.
   */
  private async investigate(
    question: string,
    write: (text: string) => void,
  ): Promise<string> {
    if (this.session.provider.name !== "anthropic" || !this.agentModel) {
      return "/investigate runs on Anthropic models only. Switch with /model anthropic.";
    }
    // The analyst on the /model choice; the specialists on the read task's model,
    // priced from the provider's list for /cost.
    const analyst = this.session.model;
    const readId = modelIdFor("read");
    const small =
      this.session.provider.models.find((model) => model.id === readId) ??
      analyst;
    const result = await investigate(
      question,
      {
        analyst: this.agentModel(analyst.id),
        specialist: this.agentModel(small.id),
      },
      {
        braveSearchApiKey: this.braveSearchApiKey,
        on: {
          // A fresh filter per line: one sequence left open in a thought (text a page
          // may have steered) can't swallow the lines after it, or the report.
          log: (entry) => write(`${formatEntry(entry)}\n`),
          usage: (agent, usage) =>
            this.session.record(agent === "analyst" ? analyst : small, {
              inputTokens: usage.inputTokens ?? 0,
              outputTokens: usage.outputTokens ?? 0,
              // The loop caches the prompt; /cost prices cached input at its own rate.
              cacheReadTokens: usage.inputTokenDetails?.cacheReadTokens,
              cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens,
              ...(usage.inputTokens === undefined &&
              usage.outputTokens === undefined
                ? { unreported: true as const }
                : {}),
            }),
        },
      },
    );
    return (
      `${terminalText()(result.report)}\n\n` +
      `Cost: analyst ${formatDollars(result.cost.analyst)} · knowledge ${formatDollars(result.cost.knowledge)} · ` +
      `web ${formatDollars(result.cost.web)} · total ${formatDollars(result.total)}`
    );
  }

  private async model(args: string[]): Promise<string> {
    if (args.length === 0) return this.list();
    const [name = "", id] = args;
    // `/model <model>` alone switches models on the current provider.
    const dropped =
      !Object.hasOwn(this.loaders, name) && id === undefined
        ? this.session.use(this.session.provider, name)
        : this.session.use(await this.provider(name), id);
    const now = `Now on ${this.session.provider.name}/${this.session.model.id}; the conversation continues.`;
    return dropped.length === 0
      ? now
      : `${now} Dropped ${dropped.join(" and ")}, which ${this.session.provider.name} doesn't accept.`;
  }

  private async list(): Promise<string> {
    const lines: string[] = [];
    for (const name of Object.keys(this.loaders)) {
      try {
        const provider = await this.provider(name);
        for (const model of provider.models) {
          const current =
            provider.name === this.session.provider.name &&
            model.id === this.session.model.id;
          const price =
            model.billing === "subscription"
              ? "your subscription"
              : model.inputPrice === undefined ||
                  model.outputPrice === undefined
                ? "no published price"
                : `$${model.inputPrice} in, $${model.outputPrice} out per million tokens`;
          lines.push(
            `${current ? "*" : " "} ${provider.name} ${model.id} (${price})`,
          );
        }
      } catch (error) {
        lines.push(`  ${name}: ${(error as Error).message}`);
      }
    }
    return lines.join("\n");
  }

  private async provider(name: string): Promise<Provider> {
    const cached = this.loaded.get(name);
    if (cached) return cached;
    const load = Object.hasOwn(this.loaders, name)
      ? this.loaders[name]
      : undefined;
    if (!load) {
      throw new Error(
        `Unknown provider "${name}". Expected one of: ${Object.keys(this.loaders).join(", ")}.`,
      );
    }
    const provider = await load();
    this.loaded.set(name, provider);
    return provider;
  }
}
