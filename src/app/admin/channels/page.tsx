import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CHANNEL_NAMES } from "@/lib/channel-names";
import { pageMetadata } from "@/lib/metadata";
import { listOutbound, type OutboundState } from "@/lib/outbound";
import { requireUser } from "@/lib/require-user";
import { utcMinute as when } from "@/lib/utils";

export const metadata = pageMetadata({
  title: "Channels",
  description:
    "Each reply sent by SMS or WhatsApp and where it stands, for employees and above.",
  path: "/admin/channels",
});

/** How many replies the page lists, newest first. */
const SHOWN = 100;

/** How each state reads, and its badge. */
const STATES: Record<
  OutboundState,
  { label: string; variant: "default" | "secondary" | "destructive" }
> = {
  queued: { label: "Queued", variant: "secondary" },
  sent: { label: "Sent", variant: "default" },
  retrying: { label: "Retrying", variant: "secondary" },
  failed: { label: "Failed", variant: "destructive" },
};

/**
 * The replies WorkBot sent by SMS and WhatsApp, employees and above only, since each
 * names a phone number and holds a reply: the newest 100, each with where it stands on
 * WorkBot's side (queued, sent, retrying, failed), Twilio's id and latest status, and
 * the error that stopped or delayed it, such as "no Twilio account is configured".
 */
export default async function ChannelsPage() {
  await requireUser("employee");
  const replies = await listOutbound(SHOWN);

  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Channels</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        The newest {SHOWN} replies sent by SMS or WhatsApp, and where each
        stands.
      </p>
      {replies.length === 0 ? (
        <p className="mt-10 text-sm text-muted-foreground">
          No reply has been sent by SMS or WhatsApp yet.
        </p>
      ) : (
        <Table className="mt-8">
          <TableHeader>
            <TableRow>
              <TableHead>Queued</TableHead>
              <TableHead>To</TableHead>
              <TableHead>Reply</TableHead>
              <TableHead>State</TableHead>
              <TableHead>Twilio</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {replies.map((reply) => (
              <TableRow key={reply.id}>
                <TableCell className="whitespace-nowrap align-top">
                  {when(reply.created_at)}
                </TableCell>
                <TableCell className="align-top">
                  <span className="block">{reply.address}</span>
                  <span className="text-xs text-muted-foreground">
                    {CHANNEL_NAMES[reply.channel]}
                  </span>
                </TableCell>
                <TableCell className="max-w-md align-top whitespace-normal">
                  <span className="line-clamp-3">
                    {reply.template ? "The approved template" : reply.body}
                  </span>
                </TableCell>
                <TableCell className="align-top whitespace-normal">
                  <Badge variant={STATES[reply.state].variant}>
                    {STATES[reply.state].label}
                  </Badge>
                  {reply.error ? (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {reply.error}
                    </span>
                  ) : null}
                  {reply.attempts > 1 ? (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {reply.attempts} attempts
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="align-top text-xs">
                  {reply.provider_id ? (
                    <>
                      <code className="block">{reply.provider_id}</code>
                      <span className="text-muted-foreground">
                        {reply.provider_status ?? "no status yet"}
                      </span>
                    </>
                  ) : (
                    <span className="text-muted-foreground">Not sent</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </main>
  );
}
