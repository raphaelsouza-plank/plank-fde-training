import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type FormField } from "@/lib/entity-model";

/** A stored record as a generated page lists it. */
export type EntityRow = {
  id: string;
  createdAt: Date;
  [field: string]: unknown;
};

/** A value as a cell shows it: a dash when empty, Yes or No for a checkbox. */
function cell(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

/**
 * The records a generated admin page lists, a column per field and the day each was
 * added, or a line saying there are none yet. `noun` is the records' plural, in lower
 * case ("vendors").
 */
export function EntityTable({
  fields,
  rows,
  noun,
}: {
  fields: readonly FormField[];
  rows: readonly EntityRow[];
  noun: string;
}) {
  if (rows.length === 0) {
    return <p className="mt-6 text-sm text-muted-foreground">No {noun} yet.</p>;
  }
  return (
    <Table className="mt-6">
      <TableHeader>
        <TableRow>
          {fields.map((field) => (
            <TableHead key={field.name}>{field.label}</TableHead>
          ))}
          <TableHead>Added</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id}>
            {fields.map((field) => (
              <TableCell key={field.name}>{cell(row[field.name])}</TableCell>
            ))}
            <TableCell>{row.createdAt.toISOString().slice(0, 10)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
