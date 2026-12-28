import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { teamRule, type Ticket } from "@/lib/unified";

const TIME = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/**
 * The copy of the customer's tickets: when it was last pulled, then each ticket with its
 * id (a link to the issue or request), title, state, team (and the rule that set it),
 * labels and last update, newest first.
 */
export function TicketsView({
  tickets,
  sync,
}: {
  tickets: Ticket[];
  sync: { pulled_at: Date; count: number } | null;
}) {
  return (
    <section className="mt-6">
      <p className="text-sm text-muted-foreground">
        {sync
          ? `Last pulled ${TIME.format(sync.pulled_at)} UTC, bringing ${sync.count} ${sync.count === 1 ? "issue" : "issues"}.`
          : "Never pulled yet."}
      </p>
      {tickets.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground">
          No tickets in the copy.
        </p>
      ) : (
        <Table className="mt-4">
          <TableHeader>
            <TableRow>
              <TableHead>Ticket</TableHead>
              <TableHead>Title</TableHead>
              <TableHead>State</TableHead>
              <TableHead>Team</TableHead>
              <TableHead>Labels</TableHead>
              <TableHead>Updated</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tickets.map((ticket) => (
              <TableRow key={ticket.id}>
                <TableCell>
                  <a
                    href={ticket.link}
                    className="underline underline-offset-4"
                  >
                    {ticket.id}
                  </a>
                </TableCell>
                <TableCell>{ticket.title}</TableCell>
                <TableCell>{ticket.state}</TableCell>
                <TableCell>
                  {ticket.team ?? "None"}
                  {teamRule(ticket) ? ` (rule ${teamRule(ticket)})` : ""}
                </TableCell>
                <TableCell>{ticket.labels.join(", ")}</TableCell>
                <TableCell>{TIME.format(ticket.updated_at)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
