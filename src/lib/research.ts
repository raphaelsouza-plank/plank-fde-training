/**
 * A research chain over the company policies (and the web, with a Brave Search key):
 *
 * 1. Plan: the small model picks up to 3 policies by slug and up to 3 web searches, as
 *    JSON. An invalid plan is retried once, with the error, before the chain gives up.
 * 2. Read: the chosen policies are read from `content/policies`; with a Brave key, the
 *    top result of each search is fetched too.
 * 3. Extract: the large model writes the facts relevant to the question from each
 *    source, as bullet points.
 * 4. Write: the large model answers from those notes alone, with a numbered citation
 *    after every fact and a source list at the end.
 *
 * Progress goes to `on`: `step` as each stage starts, `text` as the answer streams, and
 * `spend` after every model call, so a session can count the whole chain's cost.
 *
 * Relative `.ts` imports, so `pnpm chat` can load this in plain Node.
 */
import { z } from "zod";

import { getPolicy, listPolicies } from "./policies.ts";
import type { Model, Provider, Usage } from "./providers.ts";
import { readPage, searchWeb } from "./web.ts";

export const MAX_POLICIES = 3;
export const MAX_SEARCHES = 3;
/** Output cap for each call in the chain. */
export const RESEARCH_MAX_TOKENS = 1_000;

export type ResearchEvents = {
  /** A stage starts, e.g. "Planning", "Reading 2 sources". */
  step(message: string): void;
  /** The answer, as it streams. */
  text(delta: string): void;
  /** A model call finished, with the tokens it used. */
  spend(model: Model, usage: Usage): void;
};

export type Source = {
  /** The number the answer cites, from 1. */
  id: number;
  title: string;
  /** Where it came from: `content/policies/<slug>.md` or a URL. */
  ref: string;
  text: string;
};

export type ResearchPlan = { policies: string[]; searches: string[] };

export type ResearchResult = {
  plan: ResearchPlan;
  sources: Source[];
  /** One bullet-point note per source, in source order. */
  notes: string[];
  answer: string;
};

export type ResearchOptions = {
  /** The planning model; the provider's first (smallest) model by default. */
  small?: string;
  /** The extracting and writing model; the provider's second model by default. */
  large?: string;
  /** With a key, the plan's searches run and each top result is read. */
  braveSearchApiKey?: string | null;
  /** Replaces the web search; tests pass a fake. */
  search?: typeof searchWeb;
  /** Replaces the page reader; tests pass a fake. */
  read?: typeof readPage;
};

const PlanSchema = z.object({
  policies: z.array(z.string()).max(MAX_POLICIES),
  searches: z.array(z.string().trim().min(1)).max(MAX_SEARCHES),
});

/** The plan in a model's reply: the JSON object, even inside a code fence or prose. */
export function parsePlan(reply: string): ResearchPlan {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start === -1 || end < start) {
    throw new Error("The reply holds no JSON object.");
  }
  let json: unknown;
  try {
    json = JSON.parse(reply.slice(start, end + 1));
  } catch (error) {
    throw new Error(`The JSON is not valid: ${(error as Error).message}`);
  }
  const result = PlanSchema.safeParse(json);
  if (!result.success) {
    throw new Error(
      `The plan does not match: ${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}

function modelOf(
  provider: Provider,
  id: string | undefined,
  fallback: Model,
): Model {
  if (id === undefined) return fallback;
  const model = provider.models.find((known) => known.id === id);
  if (!model) {
    throw new Error(`Unknown ${provider.name} model "${id}".`);
  }
  return model;
}

/** Runs the four-step research chain for `question` on `provider`. */
export async function research(
  question: string,
  provider: Provider,
  on: ResearchEvents,
  options: ResearchOptions = {},
): Promise<ResearchResult> {
  const small = modelOf(provider, options.small, provider.models[0]);
  const large = modelOf(
    provider,
    options.large,
    provider.models[1] ?? provider.models[0],
  );

  /** One model call; its text, with its usage reported through `spend`. */
  async function call(
    model: Model,
    system: string,
    user: string,
    onText?: (delta: string) => void,
  ): Promise<string> {
    let reply = "";
    const usage = await provider.stream(
      {
        model: model.id,
        system,
        messages: [{ role: "user", content: user }],
        maxTokens: RESEARCH_MAX_TOKENS,
      },
      {
        text: (delta) => {
          reply += delta;
          onText?.(delta);
        },
      },
    );
    on.spend(model, usage);
    return reply;
  }

  // 1. Plan, on the small model.
  on.step(`Planning on ${small.id}`);
  const catalog = listPolicies();
  const known = new Set(catalog.map((policy) => policy.slug));
  const planSystem = [
    "You plan research for a question from a company's employee.",
    `Pick up to ${MAX_POLICIES} company policies that could answer it, by slug, and up to ` +
      `${MAX_SEARCHES} web searches for anything the policies cannot cover (none when the policies are enough).`,
    'Reply with only a JSON object: {"policies": ["slug"], "searches": ["query"]}.',
    "",
    "The policies (slug: title, summary):",
    ...catalog.map(
      (policy) => `${policy.slug}: ${policy.title}, ${policy.summary}`,
    ),
  ].join("\n");
  let plan: ResearchPlan;
  const first = await call(small, planSystem, question);
  try {
    plan = parsePlan(first);
  } catch (error) {
    on.step("The plan was not valid JSON; asking again");
    const retry = await call(
      small,
      planSystem,
      `${question}\n\nYour last reply could not be used (${(error as Error).message}). ` +
        "Reply with only the JSON object.",
    );
    plan = parsePlan(retry);
  }
  // Slugs the model made up are dropped, never read.
  plan = { ...plan, policies: plan.policies.filter((slug) => known.has(slug)) };

  // 2. Read the policies, and the top web result of each search with a Brave key.
  const searches = options.braveSearchApiKey ? plan.searches : [];
  on.step(
    `Reading ${plan.policies.length} ${plan.policies.length === 1 ? "policy" : "policies"}` +
      (searches.length > 0 ? ` and ${searches.length} web results` : ""),
  );
  const sources: Source[] = [];
  for (const slug of plan.policies) {
    const policy = getPolicy(slug);
    if (!policy) continue;
    sources.push({
      id: sources.length + 1,
      title: `${policy.title} policy`,
      ref: `content/policies/${slug}.md`,
      text: policy.body,
    });
  }
  if (options.braveSearchApiKey) {
    const search = options.search ?? searchWeb;
    const read = options.read ?? readPage;
    for (const query of searches) {
      try {
        const [top] = await search(query, {
          apiKey: options.braveSearchApiKey,
          count: 1,
        });
        if (!top) continue;
        const page = await read(top.url);
        sources.push({
          id: sources.length + 1,
          title: page.title || top.title,
          ref: page.url,
          text: page.text,
        });
      } catch {
        // A search or page that fails is left out; the policies still answer.
      }
    }
  }

  // 3. Extract the relevant facts from each source, on the large model.
  on.step(
    `Extracting facts from ${sources.length} ${sources.length === 1 ? "source" : "sources"} on ${large.id}`,
  );
  const notes = await Promise.all(
    sources.map((source) =>
      call(
        large,
        "From the source below, write the facts that help answer the question, as " +
          "short bullet points, quoting limits, amounts and deadlines exactly. Use only " +
          'the source. If it has nothing relevant, reply "No relevant facts."',
        `Question: ${question}\n\nSource [${source.id}]: ${source.title} (${source.ref})\n` +
          `<source>\n${source.text}\n</source>`,
      ),
    ),
  );

  // 4. Write the answer from the notes, on the large model, streaming it.
  on.step(`Writing the answer on ${large.id}`);
  const answer = await call(
    large,
    [
      "Answer the employee's question using only the notes below.",
      "After every fact, cite its source by number in square brackets, like [1].",
      'End with a "Sources" list, one line per cited source: [n] title (where it is).',
      "If the notes do not answer the question, say so plainly; never guess a limit, " +
        "amount or deadline.",
    ].join("\n"),
    [
      `Question: ${question}`,
      "",
      ...sources.map(
        (source, index) =>
          `Notes from [${source.id}] ${source.title} (${source.ref}):\n${notes[index]}`,
      ),
      sources.length === 0 ? "No sources were found." : "",
    ].join("\n"),
    on.text,
  );

  return { plan, sources, notes, answer };
}
