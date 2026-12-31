import "server-only";

import type { LanguageModel } from "ai";
import { z } from "zod";

import { runAgent, type AgentLimits, type Stopped } from "./agent.ts";
import { chatTools } from "./chat.ts";
import type { Sheet, Value } from "./sheets.ts";
import {
  MAX_QUERY_ROWS,
  QUERY_TIMEOUT_MS,
  TABLE,
  withSandbox,
  type QueryResult,
  type Sandbox,
} from "./sql-sandbox.ts";
import { tool } from "./tool.ts";
import { untrusted } from "./untrusted.ts";

/**
 * Answers a question about one sheet with SQL: an agent whose one tool, query, runs a
 * SELECT in the sheet's sandbox, under the agent loop's step, dollar and time limits.
 * The model is told the columns (as SQL names them, their types and headers) and three
 * sample rows, never the table; it reads only what its queries return. What comes from
 * the sheet (its headers, the sample rows, every query's result) reaches it marked as
 * data (`untrusted`). Every query it tried comes back with the answer, with its rows or
 * why it was refused or stopped.
 */

/** The longest question and query taken. */
export const MAX_QUESTION_LENGTH = 1_000;
const MAX_SQL_LENGTH = 4_000;

/** How many rows the model is shown before it queries. */
const SAMPLE_ROWS = 3;

export type SheetAnswer = {
  /** The model's answer, or null when a limit stopped it first. */
  answer: string | null;
  stopped: Stopped;
  /** Every query the agent tried, in order, refused and stopped ones included. */
  queries: QueryResult[];
};

const QueryInput = z.strictObject({
  sql: z.string().min(1).max(MAX_SQL_LENGTH),
});

export async function ask(
  sheet: Sheet,
  question: string,
  model: LanguageModel,
  limits: Partial<AgentLimits> = {},
): Promise<SheetAnswer> {
  return withSandbox(sheet, async (sandbox) => {
    const queries: QueryResult[] = [];
    // The text each query handed the model, to the result it holds, for the page.
    const ran = new Map<string, QueryResult>();
    const take = (text: string) => {
      const result = ran.get(text);
      ran.delete(text);
      return result;
    };
    const query = tool({
      name: "query",
      description: `Runs one SELECT statement on the table ${TABLE} and returns its columns and up to ${MAX_QUERY_ROWS} rows, with more: true when more matched. Use it for every figure in your answer: aggregate in SQL (count, sum, avg, group by) rather than reading rows.`,
      access: "viewer",
      input: QueryInput,
      run: async ({ sql }) => {
        const result = await sandbox.query(sql);
        const text = untrusted(
          "the spreadsheet, through a query",
          JSON.stringify(result),
        );
        ran.set(text, result);
        return text;
      },
    });
    const result = await runAgent({
      model,
      system: systemPrompt(sheet, sandbox),
      task: question,
      tools: chatTools([query]),
      limits,
      on: {
        // Every call, as it ran: the sandbox's result, or why it never reached it (a
        // refused role, an invalid input, the time limit).
        tool: (call) =>
          queries.push(
            (!call.failed && take(call.result)) || {
              sql: sqlOf(call.input),
              ok: false,
              error: call.result,
            },
          ),
      },
    });
    return { answer: result.answer, stopped: result.stopped, queries };
  });
}

/** The SQL a call asked for, as far as it can be read from input the tool refused. */
function sqlOf(input: unknown): string {
  const sql = (input as { sql?: unknown } | null)?.sql;
  return typeof sql === "string" ? sql : (JSON.stringify(input) ?? "");
}

/** What the model knows of the sheet: its columns and three sample rows. */
export function systemPrompt(
  sheet: Sheet,
  sandbox: Pick<Sandbox, "identifier">,
) {
  const columns = sheet.columns
    .map((column) => `- ${sandbox.identifier(column.name)} ${column.type}`)
    .join("\n");
  const headers = JSON.stringify(sheet.columns.map((column) => column.header));
  const samples = sheet.rows
    .slice(0, SAMPLE_ROWS)
    .map((row) => JSON.stringify(row.map(shown)))
    .join("\n");
  return [
    `You answer questions about a spreadsheet loaded as the DuckDB table ${TABLE}, with ${sheet.rows.length} rows.`,
    `Columns, as SQL names them (a reserved word is quoted, and must stay quoted):\n${columns}`,
    untrusted(
      "the spreadsheet: its headers, then its first rows, in column order",
      `${headers}\n${samples || "(no rows)"}`,
    ),
    [
      "Use the query tool for every figure you give: never guess or estimate one.",
      `Each query is exactly one SELECT statement; it returns at most ${MAX_QUERY_ROWS} rows and stops after ${QUERY_TIMEOUT_MS / 1000} seconds, so aggregate in SQL.`,
      "Answer in a few plain sentences with the figure itself. If the sheet can't answer the question, say so.",
    ].join("\n"),
  ].join("\n\n");
}

const shown = (value: Value) =>
  value instanceof Date ? value.toISOString() : value;
