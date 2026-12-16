import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type PromptVersion } from "@/lib/prompts";

const DATE = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/** Each version with its note, the date it was added (UTC) and its share; the text folds open. */
export function PromptsView({ versions }: { versions: PromptVersion[] }) {
  return (
    <Table className="mt-6">
      <TableHeader>
        <TableRow>
          <TableHead>Version</TableHead>
          <TableHead>Note</TableHead>
          <TableHead>Added</TableHead>
          <TableHead className="text-right">Share</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {versions.map((v) => (
          <TableRow key={v.version}>
            <TableCell className="align-top font-mono">@{v.version}</TableCell>
            <TableCell className="max-w-md align-top whitespace-normal">
              {v.note || <span className="text-muted-foreground">No note</span>}
              <details className="mt-1">
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  Text
                </summary>
                <pre className="mt-2 max-h-64 overflow-auto text-xs whitespace-pre-wrap">
                  {v.text}
                </pre>
              </details>
            </TableCell>
            <TableCell className="align-top">
              {DATE.format(v.createdAt)} UTC
            </TableCell>
            <TableCell className="text-right align-top tabular-nums">
              {v.share > 0 ? (
                `${v.share}%`
              ) : (
                <Badge variant="outline">No traffic</Badge>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
