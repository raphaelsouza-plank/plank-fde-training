import Link from "next/link";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type StoredSheet, type Totals } from "@/lib/sheets";

const when = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/** The Total row's check, in words: reconciled, off by how much per column, or none. */
export function totalsText(totals: Totals | null): string {
  if (totals === null) return "No Total row";
  if (totals.reconciled) return "The totals reconcile";
  return totals.figures
    .filter((figure) => figure.difference !== 0)
    .map(
      (figure) =>
        `${figure.column} is off by ${figure.difference} (total ${figure.total}, sum ${figure.sum})`,
    )
    .join("; ");
}

/** The stored sheets, newest first: each one's rows, typed columns and totals. */
export function SheetsTable({ sheets }: { sheets: StoredSheet[] }) {
  if (sheets.length === 0) {
    return <p className="mt-6 text-sm text-muted-foreground">No sheets yet.</p>;
  }
  return (
    <Table className="mt-6">
      <TableHeader>
        <TableRow>
          <TableHead>Sheet</TableHead>
          <TableHead className="text-right">Rows</TableHead>
          <TableHead>Columns</TableHead>
          <TableHead>Totals</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sheets.map((sheet) => (
          <TableRow key={sheet.id} className="align-top">
            <TableCell>
              <Link
                href={`/admin/sheets/${sheet.id}`}
                className="font-medium underline-offset-4 hover:underline"
              >
                {sheet.name}
              </Link>
              <div className="text-xs text-muted-foreground">
                {sheet.uploaded_by}, {when.format(sheet.created_at)} UTC
              </div>
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {sheet.row_count.toLocaleString("en-US")}
            </TableCell>
            <TableCell>
              <ul className="font-mono text-xs">
                {sheet.columns.map((column) => (
                  <li key={column.name}>
                    {column.name}{" "}
                    <span className="text-muted-foreground">{column.type}</span>
                  </li>
                ))}
              </ul>
            </TableCell>
            <TableCell
              className={
                sheet.totals && !sheet.totals.reconciled
                  ? "whitespace-normal text-destructive"
                  : "whitespace-normal"
              }
            >
              {totalsText(sheet.totals)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
