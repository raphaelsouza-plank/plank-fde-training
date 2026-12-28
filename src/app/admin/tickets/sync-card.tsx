import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { type SyncSummary } from "@/lib/tickets";

import { Stat } from "../traces/traces-view";

/** A median lag in whole seconds, "—" with none. */
const seconds = (lag: number | null) =>
  lag === null ? "—" : `${Math.round(lag).toLocaleString("en-US")} s`;

/**
 * How fresh the copy is: how many tickets it holds, the median lag of the last day's
 * webhook changes beside the pulls', and the last day's reconciliation, if one ran.
 */
export function SyncCard({ summary }: { summary: SyncSummary }) {
  const { size, webhook_lag_s, pull_lag_s, reconciled_at, missed, gone } =
    summary;
  return (
    <Card className="mt-6" aria-labelledby="sync-heading">
      <CardHeader>
        <CardTitle id="sync-heading">Freshness</CardTitle>
        <CardDescription>
          How far the copy runs behind GitHub, over the last 24 hours.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-3 gap-3">
          <Stat label="Tickets" value={size.toLocaleString("en-US")} />
          <Stat label="Webhook lag" value={seconds(webhook_lag_s)} />
          <Stat label="Pull lag" value={seconds(pull_lag_s)} />
        </dl>
        <p className="mt-4 text-sm text-muted-foreground">
          {reconciled_at === null
            ? "No reconciliation in the last day."
            : `Reconciled at ${reconciled_at.toISOString().slice(11, 16)} UTC: ${missed} missed, ${gone} gone.`}
        </p>
      </CardContent>
    </Card>
  );
}
