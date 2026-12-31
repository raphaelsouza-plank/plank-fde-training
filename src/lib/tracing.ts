import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import { z } from "zod";

// Relative `.ts` imports, not `@/`, so `pnpm chat` (plain Node) can load this module.
import { query } from "./db.ts";
import { costOf, type CallUsage } from "./providers.ts";
import { redact } from "./redact.ts";

/**
 * A row per model call in the `traces` table: who it was for, what it cost and how long
 * it took. `withTrace` names the caller for everything inside it; `traced(model)` records
 * each call the model makes; `traceSummary` reads the table back for /admin/traces.
 */

/** Who a call is for (a visitor id, `api`, `admin`, `workflow`, `terminal`), what made it, and the prompt's version. */
export const TraceContextSchema = z.object({
  caller: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  prompt: z.string().trim().min(1).max(100),
});
export type TraceContext = z.infer<typeof TraceContextSchema>;

/** The context of a call made outside any `withTrace`: recorded, never dropped. */
export const UNTRACED: TraceContext = {
  caller: "unknown",
  name: "unknown",
  prompt: "unknown",
};

/** The caller every API caller without a visitor cookie shares (a curl, a script). */
export const API_CALLER = "api";

const store = new AsyncLocalStorage<TraceContext>();

/** Runs `fn` with `context` as the trace context of every model call inside it. */
export function withTrace<T>(context: TraceContext, fn: () => T): T {
  return store.run(TraceContextSchema.parse(context), fn);
}

/** The caller of the current `withTrace`, `unknown` outside any, as its calls are traced. */
export function currentCaller(): string {
  return (store.getStore() ?? UNTRACED).caller;
}

/** One model call, as it is stored. */
export type Trace = TraceContext & {
  model: string;
  input: number;
  output: number;
  /** Input tokens read from the prompt cache. */
  cached: number;
  dollars: number;
  /** Null when the caller didn't time the call, as for an investigation's steps in `pnpm chat`. */
  ms: number | null;
  ok: boolean;
  error: string | null;
};

/** Longest error message kept, in characters. */
const MAX_ERROR = 1_000;

/** Longest a call waits for its trace to be stored, in ms: a slow database never stalls a reply. */
export const RECORD_TIMEOUT_MS = 2_000;

/**
 * Stores one call. Never throws, and never waits past RECORD_TIMEOUT_MS: a tracing
 * failure or a slow database is logged, and the call it describes goes on as if nothing
 * happened (a slow insert still finishes in the background).
 */
export function recordTrace(trace: Trace): Promise<void> {
  return record(() => trace);
}

/** recordTrace for a row still to be built, so a row that can't be built is logged too. */
async function record(row: () => Trace): Promise<void> {
  // The one guard: it never rejects, even once the wait below has given up.
  const stored = Promise.resolve()
    .then(() => insert(row()))
    .catch((error: unknown) => {
      console.error("Tracing failed; the call went on untraced:", error);
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), RECORD_TIMEOUT_MS);
  });
  if ((await Promise.race([stored, late])) === "late") {
    console.error(
      `Tracing took over ${RECORD_TIMEOUT_MS} ms; the call went on without waiting.`,
    );
  }
  clearTimeout(timer);
}

async function insert(trace: Trace): Promise<void> {
  await query(
    `INSERT INTO traces
       (caller, name, prompt, model, input, output, cached, dollars, ms, ok, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      trace.caller,
      trace.name,
      trace.prompt,
      trace.model,
      trace.input,
      trace.output,
      trace.cached,
      trace.dollars,
      trace.ms,
      trace.ok,
      // Redacted before the cut, so a cut never leaves part of a key unlabelled; a
      // margin past MAX_ERROR bounds the scan of a huge error and still holds any key.
      trace.error === null
        ? null
        : redact(trace.error.slice(0, MAX_ERROR + 256)).slice(0, MAX_ERROR),
    ],
  );
}

/** A trace's token counts and dollars, from a call's usage as the AI SDK reports it. */
function measure(
  model: string,
  usage: CallUsage,
): Pick<Trace, "input" | "output" | "cached" | "dollars"> {
  return {
    input: usage.inputTokens ?? 0,
    output: usage.outputTokens ?? 0,
    cached: usage.inputTokenDetails?.cacheReadTokens ?? 0,
    dollars: costOf(model, usage),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The provider's usage (`LanguageModelV4Usage`) as the AI SDK's `CallUsage`. */
export type ProviderUsage = {
  inputTokens: {
    total: number | undefined;
    cacheRead: number | undefined;
    cacheWrite: number | undefined;
  };
  outputTokens: { total: number | undefined };
};

export function callUsage(usage: ProviderUsage): CallUsage {
  return {
    inputTokens: usage.inputTokens.total,
    outputTokens: usage.outputTokens.total,
    inputTokenDetails: {
      cacheReadTokens: usage.inputTokens.cacheRead,
      cacheWriteTokens: usage.inputTokens.cacheWrite,
    },
  };
}

/**
 * Starts timing a call under the current context, taken now, since a stream can finish
 * after the request's store is gone. The returned function records it, once.
 */
function start(model: string) {
  const context = store.getStore() ?? UNTRACED;
  const began = performance.now();
  let done = false;
  return async (usage: ProviderUsage | undefined, error?: unknown) => {
    if (done) return;
    done = true;
    const ms = Math.round(performance.now() - began);
    await record(() => {
      const reason =
        error !== undefined
          ? messageOf(error)
          : usage
            ? null
            : "The stream ended without reporting its usage.";
      return {
        ...context,
        model,
        ...measure(model, usage ? callUsage(usage) : {}),
        ms,
        ok: reason === null,
        error: reason,
      };
    });
  };
}

const tracing: LanguageModelMiddleware = {
  specificationVersion: "v4",

  wrapGenerate: async ({ doGenerate, model }) => {
    const finish = start(model.modelId);
    try {
      const result = await doGenerate();
      await finish(result.usage);
      return result;
    } catch (error) {
      await finish(undefined, error);
      throw error;
    }
  },

  // A stream fails in 2 ways: doStream rejects, recorded as it throws, or the stream
  // carries an error part, recorded at flush.
  wrapStream: async ({ doStream, model }) => {
    const finish = start(model.modelId);
    let result: Awaited<ReturnType<typeof doStream>>;
    try {
      result = await doStream();
    } catch (error) {
      await finish(undefined, error);
      throw error;
    }
    let usage: ProviderUsage | undefined;
    let failure: unknown;
    const reader = result.stream.getReader();
    const stream = new ReadableStream<StreamPart<typeof result.stream>>({
      async pull(controller) {
        let next: Awaited<ReturnType<typeof reader.read>>;
        try {
          next = await reader.read();
        } catch (error) {
          // The source broke mid-stream: recorded as failed, and the error passed on.
          await finish(usage, error);
          controller.error(error);
          return;
        }
        if (next.done) {
          await finish(usage, failure);
          controller.close();
          return;
        }
        const part = next.value;
        if (part.type === "finish") usage = part.usage;
        // An error part without a payload still fails the call.
        if (part.type === "error") {
          failure ??= part.error ?? new Error("The stream carried an error.");
        }
        controller.enqueue(part);
      },
      // The reader gave up (a client that went away): the source first, so it stops
      // spending tokens. Only a call cut off before its finish part fails for the cancel.
      async cancel(reason) {
        await reader.cancel(reason);
        const cutOff = usage
          ? undefined
          : (reason ?? new Error("The stream was cancelled."));
        await finish(usage, failure ?? cutOff);
      },
    });
    return { ...result, stream };
  },
};

type Wrappable = Parameters<typeof wrapLanguageModel>[0]["model"];

type StreamPart<S> = S extends ReadableStream<infer Part> ? Part : never;

/** `model`, recording each call it makes in the traces table. */
export function traced<M extends Wrappable>(model: M): M {
  return wrapLanguageModel({ model, middleware: tracing }) as M;
}

const SummarySchema = z.object({
  calls: z.coerce.number(),
  errors: z.coerce.number(),
  dollars: z.coerce.number(),
  cached: z.coerce.number(),
  p50: z.coerce.number().nullable(),
  p95: z.coerce.number().nullable(),
});

const CallerSpendSchema = z.object({
  caller: z.string(),
  calls: z.coerce.number(),
  dollars: z.coerce.number(),
});

const PromptSpendSchema = z.object({
  prompt: z.string(),
  calls: z.coerce.number(),
  dollars: z.coerce.number(),
  p50: z.coerce.number().nullable(),
  p95: z.coerce.number().nullable(),
});

const StoredTraceSchema = z.object({
  time: z.coerce.date(),
  caller: z.string(),
  name: z.string(),
  prompt: z.string(),
  model: z.string(),
  input: z.coerce.number(),
  output: z.coerce.number(),
  cached: z.coerce.number(),
  dollars: z.coerce.number(),
  ms: z.coerce.number().nullable(),
  ok: z.boolean(),
  error: z.string().nullable(),
});
export type StoredTrace = z.infer<typeof StoredTraceSchema>;

export type TraceSummary = z.infer<typeof SummarySchema> & {
  byCaller: z.infer<typeof CallerSpendSchema>[];
  byPrompt: z.infer<typeof PromptSpendSchema>[];
  latest: StoredTrace[];
};

/** A window of hours, checked: more than 0, at most a year. */
const windowOf = (hours: number) =>
  z
    .number()
    .positive()
    .max(24 * 366)
    .parse(hours);

const since = `time > now() - make_interval(secs => $1 * 3600)`;

/** The last `hours` of calls in one query: their count, errors and dollars. */
export async function traceTotals(
  hours: number,
): Promise<{ calls: number; errors: number; dollars: number }> {
  const [totals] = await query(
    `SELECT count(*) AS calls, count(*) FILTER (WHERE NOT ok) AS errors,
       coalesce(sum(dollars), 0) AS dollars
     FROM traces WHERE ${since}`,
    [windowOf(hours)],
  );
  return SummarySchema.pick({ calls: true, errors: true, dollars: true }).parse(
    totals,
  );
}

const SpendSchema = z.object({
  calls: z.coerce.number(),
  dollars: z.coerce.number(),
  p95: z.coerce.number().nullable(),
});

/**
 * What the calls under one context cost since `since`: their count, dollars and 95th
 * percentile latency in ms (null with no calls). A null prompt matches only a null
 * prompt.
 */
export async function spend(
  ctx: { caller: string; name: string; prompt: string | null },
  since: Date,
): Promise<z.infer<typeof SpendSchema>> {
  const [row] = await query(
    `SELECT count(*) AS calls, coalesce(sum(dollars), 0) AS dollars,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) AS p95
     FROM traces
     WHERE caller = $1 AND name = $2 AND prompt IS NOT DISTINCT FROM $3 AND time >= $4`,
    [ctx.caller, ctx.name, ctx.prompt, since.toISOString()],
  );
  return SpendSchema.parse(row);
}

/** Calls shown under "latest" in a summary. */
export const LATEST_CALLS = 20;

/**
 * The last `hours` of calls: their count, errors, dollars and cached tokens, the median
 * (p50) and 95th percentile (p95) latency in ms, spend by caller, spend and latency by
 * prompt version, and the latest calls, newest first.
 */
export async function traceSummary(hours: number): Promise<TraceSummary> {
  const window = windowOf(hours);
  const latency = `percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) AS p50,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) AS p95`;
  const [totals, callers, prompts, latest] = await Promise.all([
    query(
      `SELECT count(*) AS calls, count(*) FILTER (WHERE NOT ok) AS errors,
         coalesce(sum(dollars), 0) AS dollars, coalesce(sum(cached), 0) AS cached,
         ${latency}
       FROM traces WHERE ${since}`,
      [window],
    ),
    query(
      `SELECT caller, count(*) AS calls, sum(dollars) AS dollars
       FROM traces WHERE ${since}
       GROUP BY caller ORDER BY dollars DESC, caller`,
      [window],
    ),
    query(
      `SELECT prompt, count(*) AS calls, sum(dollars) AS dollars, ${latency}
       FROM traces WHERE ${since}
       GROUP BY prompt ORDER BY dollars DESC, prompt`,
      [window],
    ),
    query(
      `SELECT time, caller, name, prompt, model, input, output, cached, dollars, ms, ok,
         error
       FROM traces WHERE ${since}
       ORDER BY time DESC, seq DESC LIMIT ${LATEST_CALLS}`,
      [window],
    ),
  ]);
  return {
    ...SummarySchema.parse(totals[0]),
    byCaller: callers.map((row) => CallerSpendSchema.parse(row)),
    byPrompt: prompts.map((row) => PromptSpendSchema.parse(row)),
    latest: latest.map((row) => StoredTraceSchema.parse(row)),
  };
}

const FailoverSchema = z.object({
  time: z.coerce.date(),
  caller: z.string(),
  name: z.string(),
  from: z.string(),
  to: z.string(),
  error: z.string().nullable(),
});
export type Failover = z.infer<typeof FailoverSchema>;

/** Failovers shown at most. */
export const LATEST_FAILOVERS = 50;

/**
 * The last `hours` of failovers, newest first: a failed call whose next call under the
 * same caller, name and prompt ran on another model within a minute, as the routing
 * chain falls back (src/lib/routing.ts). The chain records no row of its own, so this is
 * read from the calls each model recorded: a failed call the caller retried on another
 * model by hand counts too.
 */
export async function failovers(hours: number): Promise<Failover[]> {
  const rows = await query(
    `SELECT time, caller, name, model AS "from", next_model AS "to", error
     FROM (
       SELECT time, caller, name, model, ok, error, seq,
         lead(model) OVER calls AS next_model, lead(time) OVER calls AS next_time
       FROM traces WHERE ${since}
       WINDOW calls AS (PARTITION BY caller, name, prompt ORDER BY seq)
     ) AS calls
     WHERE NOT ok AND next_model <> model AND next_time - time < interval '1 minute'
     ORDER BY time DESC, seq DESC LIMIT ${LATEST_FAILOVERS}`,
    [windowOf(hours)],
  );
  return rows.map((row) => FailoverSchema.parse(row));
}
