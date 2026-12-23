import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type TraceSummary } from "@/lib/tracing";

const TIME = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "UTC",
});

/** Characters of a tenant shown: enough to tell visitors apart, too few to act as one. */
export const TENANT_CHARACTERS = 8;

/** A tenant as the page shows it: a visitor's id cut to its first 8 characters. */
export function shortTenant(tenant: string): string {
  return tenant.slice(0, TENANT_CHARACTERS);
}

export function dollars(value: number): string {
  return `$${value.toFixed(value >= 1 ? 2 : 6)}`;
}

export function milliseconds(value: number | null): string {
  return value === null
    ? "—"
    : `${Math.round(value).toLocaleString("en-US")} ms`;
}

/** Said in place of a table that has no rows. */
export const NO_CALLS = "No calls in the last 24 hours.";

function NoCalls() {
  return <p className="mt-3 text-sm text-muted-foreground">{NO_CALLS}</p>;
}

export function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/** The traces summary: totals, spend by tenant and by prompt version, and the latest calls. */
export function TracesView({ summary }: { summary: TraceSummary }) {
  return (
    <>
      <dl className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-3">
        <Stat label="Calls" value={summary.calls.toLocaleString("en-US")} />
        <Stat label="Errors" value={summary.errors.toLocaleString("en-US")} />
        <Stat label="Dollars" value={dollars(summary.dollars)} />
        <Stat
          label="Cached tokens"
          value={summary.cached.toLocaleString("en-US")}
        />
        <Stat label="p50 latency" value={milliseconds(summary.p50)} />
        <Stat label="p95 latency" value={milliseconds(summary.p95)} />
      </dl>

      <section aria-labelledby="tenants-heading" className="mt-10">
        <h2 id="tenants-heading" className="text-lg font-medium">
          Spend by tenant
        </h2>
        {summary.byTenant.length === 0 ? (
          <NoCalls />
        ) : (
          <Table className="mt-3">
            <TableHeader>
              <TableRow>
                <TableHead>Tenant</TableHead>
                <TableHead className="text-right">Calls</TableHead>
                <TableHead className="text-right">Dollars</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {/* Keyed by position: a key is sent to the browser, and the tenant is a
                visitor's whole id. */}
              {summary.byTenant.map((row, index) => (
                <TableRow key={index}>
                  <TableCell className="font-mono">
                    {shortTenant(row.tenant)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.calls}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {dollars(row.dollars)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section aria-labelledby="prompts-heading" className="mt-10">
        <h2 id="prompts-heading" className="text-lg font-medium">
          Spend and latency by prompt version
        </h2>
        {summary.byPrompt.length === 0 ? (
          <NoCalls />
        ) : (
          <Table className="mt-3">
            <TableHeader>
              <TableRow>
                <TableHead>Prompt</TableHead>
                <TableHead className="text-right">Calls</TableHead>
                <TableHead className="text-right">Dollars</TableHead>
                <TableHead className="text-right">p50</TableHead>
                <TableHead className="text-right">p95</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {summary.byPrompt.map((row) => (
                <TableRow key={row.prompt}>
                  <TableCell className="font-mono">{row.prompt}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.calls}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {dollars(row.dollars)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {milliseconds(row.p50)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {milliseconds(row.p95)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section aria-labelledby="latest-heading" className="mt-10">
        <h2 id="latest-heading" className="text-lg font-medium">
          Latest calls
        </h2>
        {summary.latest.length === 0 ? (
          <NoCalls />
        ) : (
          <Table className="mt-3">
            <TableHeader>
              <TableRow>
                <TableHead>Time (UTC)</TableHead>
                <TableHead>Tenant</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Prompt</TableHead>
                <TableHead>Model</TableHead>
                <TableHead className="text-right">Input</TableHead>
                <TableHead className="text-right">Output</TableHead>
                <TableHead className="text-right">Cached</TableHead>
                <TableHead className="text-right">Dollars</TableHead>
                <TableHead className="text-right">Time taken</TableHead>
                <TableHead>Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {summary.latest.map((row, index) => (
                <TableRow key={index}>
                  <TableCell>{TIME.format(row.time)}</TableCell>
                  <TableCell className="font-mono">
                    {shortTenant(row.tenant)}
                  </TableCell>
                  <TableCell>{row.name}</TableCell>
                  <TableCell className="font-mono">{row.prompt}</TableCell>
                  <TableCell className="font-mono">{row.model}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.input}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.output}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.cached}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {dollars(row.dollars)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {milliseconds(row.ms)}
                  </TableCell>
                  <TableCell>
                    {row.ok ? (
                      <Badge variant="secondary">OK</Badge>
                    ) : (
                      <>
                        <Badge
                          variant="destructive"
                          title={row.error ?? undefined}
                        >
                          Failed
                        </Badge>
                        {row.error ? (
                          <span className="ml-2 text-xs text-muted-foreground">
                            {row.error}
                          </span>
                        ) : null}
                      </>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </>
  );
}
