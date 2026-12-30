import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SheetAnswer } from "@/lib/sheet-questions";
import type { QueryResult } from "@/lib/sql-sandbox";

const STOPPED: Record<Exclude<SheetAnswer["stopped"], "answered">, string> = {
  steps: "It stopped at its step limit before answering.",
  dollars: "It stopped at its spending limit before answering.",
  time: "It stopped at its time limit before answering.",
};

/** The answer, then every query the assistant tried: its SQL and rows, or why not. */
export function SheetAnswerView({ answer }: { answer: SheetAnswer }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap">
        {answer.answer ?? STOPPED[answer.stopped as keyof typeof STOPPED]}
      </p>
      {answer.queries.length === 0 ? (
        <p className="text-sm text-muted-foreground">It ran no query.</p>
      ) : (
        <ol className="flex flex-col gap-4">
          {answer.queries.map((query, index) => (
            <li key={index} className="flex flex-col gap-2">
              <QueryView query={query} index={index} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function QueryView({ query, index }: { query: QueryResult; index: number }) {
  return (
    <>
      <p className="text-sm font-medium">
        Query {index + 1}
        {query.ok ? "" : " (refused)"}
      </p>
      <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs">
        {query.sql}
      </pre>
      {query.ok ? (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                {query.columns.map((column, at) => (
                  <TableHead key={at}>{column}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.rows.map((row, at) => (
                <TableRow key={at}>
                  {row.map((cell, column) => (
                    <TableCell key={column}>{shown(cell)}</TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {query.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No rows.</p>
          ) : null}
          {query.more ? (
            <p className="text-sm text-muted-foreground">
              More rows matched; the first {query.rows.length} are shown.
            </p>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-destructive">{query.error}</p>
      )}
    </>
  );
}

const shown = (cell: unknown) =>
  cell === null
    ? ""
    : typeof cell === "object"
      ? JSON.stringify(cell)
      : String(cell);
