import type { ReactNode } from "react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { EVAL_TASKS } from "@/lib/eval";
import type { Fleet, Table as MarkdownTable } from "@/lib/eval-board";
import { margin, type Run } from "@/lib/eval-gate";
import type { Failover } from "@/lib/tracing";

import { shortTenant } from "../traces/traces-view";
import { Sparkline } from "./sparkline";

/** A section's data, or why it couldn't be read: shown, never left out quietly. */
export type Section<T> = { value: T } | { error: string };

export type EvalsData = {
  runs: Section<Run[]>;
  failovers: Section<Failover[]>;
  comparison: Section<MarkdownTable | null>;
  fleet: Section<Fleet | null>;
};

const TIME = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

const fixed = (value: number | null) =>
  value === null ? "—" : value.toFixed(2);

/** Said where a section has nothing to show yet. */
export const EMPTY = {
  runs: "No run recorded yet: pnpm eval --record writes the first.",
  failovers: "No fallbacks in the last 24 hours.",
  comparison: "docs/frameworks.md isn't there.",
  fleet:
    "No fleet report yet: node scripts/fleet.mjs report --json writes one.",
};

function Note({ children }: { children: ReactNode }) {
  return <p className="mt-3 text-sm text-muted-foreground">{children}</p>;
}

function Heading({ children }: { children: ReactNode }) {
  return <h2 className="mt-10 text-lg font-semibold">{children}</h2>;
}

/** A section's content, or its error as an alert. */
function Read<T>({
  section,
  children,
}: {
  section: Section<T>;
  children: (value: T) => ReactNode;
}) {
  if ("error" in section) {
    return (
      <p role="alert" className="mt-3 text-sm text-destructive">
        {section.error}
      </p>
    );
  }
  return children(section.value);
}

function Runs({ runs }: { runs: Run[] }) {
  if (runs.length === 0) return <Note>{EMPTY.runs}</Note>;
  return EVAL_TASKS.map((task) => {
    const own = runs.filter((run) => run.task === task);
    if (own.length === 0) return null;
    return (
      <section key={task} aria-label={`${task} runs`} className="mt-6">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <h3 className="font-medium">{task}</h3>
          {(["smoke", "full"] as const).map((subset) => {
            const means = own
              .filter((run) => run.subset === subset && run.mean !== null)
              .map((run) => run.mean!);
            return means.length === 0 ? null : (
              <span
                key={subset}
                className="flex items-center gap-2 text-xs text-muted-foreground"
              >
                {subset}
                <Sparkline means={means} label={`${task}, ${subset}`} />
              </span>
            );
          })}
        </div>
        <Table className="mt-2">
          <TableHeader>
            <TableRow>
              <TableHead>When (UTC)</TableHead>
              <TableHead>Commit</TableHead>
              <TableHead>Subset</TableHead>
              <TableHead>Prompt or model</TableHead>
              <TableHead className="text-right">Cases</TableHead>
              <TableHead className="text-right">Mean</TableHead>
              <TableHead className="text-right">Margin</TableHead>
              <TableHead className="text-right">Hard failures</TableHead>
              <TableHead className="text-right">Failed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {own.toReversed().map((run) => (
              <TableRow key={`${run.at}-${run.subset}`}>
                <TableCell>{TIME.format(new Date(run.at))}</TableCell>
                <TableCell className="font-mono text-xs">
                  {run.commit.slice(0, 7)}
                </TableCell>
                <TableCell>{run.subset}</TableCell>
                <TableCell>{run.label}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {run.cases}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {fixed(run.mean)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {margin(run) === null ? "—" : `± ${fixed(margin(run))}`}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {run.hard}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {run.failed}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    );
  });
}

function Failovers({ failovers }: { failovers: Failover[] }) {
  if (failovers.length === 0) return <Note>{EMPTY.failovers}</Note>;
  return (
    <Table className="mt-3">
      <TableHeader>
        <TableRow>
          <TableHead>When (UTC)</TableHead>
          <TableHead>Tenant</TableHead>
          <TableHead>Name</TableHead>
          <TableHead>From</TableHead>
          <TableHead>To</TableHead>
          <TableHead>Why</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {failovers.map((f, i) => (
          <TableRow key={i}>
            <TableCell>{TIME.format(f.time)}</TableCell>
            <TableCell className="font-mono text-xs">
              {shortTenant(f.tenant)}
            </TableCell>
            <TableCell>{f.name}</TableCell>
            <TableCell>{f.from}</TableCell>
            <TableCell>{f.to}</TableCell>
            <TableCell className="max-w-64 truncate" title={f.error ?? ""}>
              {f.error ?? "—"}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Comparison({ table }: { table: MarkdownTable | null }) {
  if (table === null) return <Note>{EMPTY.comparison}</Note>;
  return (
    <Table className="mt-3">
      <TableHeader>
        <TableRow>
          {table.header.map((cell) => (
            <TableHead key={cell}>{cell}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {table.rows.map((row) => (
          <TableRow key={row[0]}>
            {row.map((cell, i) => (
              <TableCell key={i}>{cell}</TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

const minutes = (m: number) =>
  m < 60
    ? `${m}m`
    : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;

function FleetNumbers({ fleet }: { fleet: Fleet | null }) {
  if (fleet === null) return <Note>{EMPTY.fleet}</Note>;
  const brief = fleet.briefToMerge;
  return (
    <>
      <Note>As of {TIME.format(new Date(fleet.at))} UTC.</Note>
      <dl className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Tasks" value={String(fleet.tasks)} />
        <Stat label="Merged" value={String(fleet.merged)} />
        <Stat label="Waiting for a person" value={String(fleet.person)} />
        <Stat
          label="Failed or closed"
          value={`${fleet.failed} / ${fleet.closed}`}
        />
        <Stat
          label="Merges per hour"
          value={
            fleet.mergesPerHour === null ? "—" : fleet.mergesPerHour.toFixed(1)
          }
        />
        <Stat label="Reverts" value={String(fleet.reverts)} />
        <Stat
          label="Brief to merge, median"
          value={brief === null ? "—" : minutes(brief.median)}
        />
        <Stat
          label="Brief to merge, p90"
          value={brief === null ? "—" : minutes(brief.p90)}
        />
      </dl>
    </>
  );
}

/** The evals page: recorded runs per task, the day's fallbacks, the frameworks, the fleet. */
export function EvalsView({ data }: { data: EvalsData }) {
  return (
    <>
      <Heading>Recorded runs</Heading>
      <Note>
        Each run of pnpm eval --record, newest first. The margin is the change
        under which a mean is noise at that run&apos;s size.
      </Note>
      <Read section={data.runs}>{(runs) => <Runs runs={runs} />}</Read>

      <Heading>Fallbacks today</Heading>
      <Note>
        Calls that failed and were taken over by the next model on their route,
        in the last 24 hours.
      </Note>
      <Read section={data.failovers}>
        {(failovers) => <Failovers failovers={failovers} />}
      </Read>

      <Heading>Framework comparison</Heading>
      <Note>The averages from docs/frameworks.md.</Note>
      <Read section={data.comparison}>
        {(table) => <Comparison table={table} />}
      </Read>

      <Heading>The fleet</Heading>
      <Read section={data.fleet}>
        {(fleet) => <FleetNumbers fleet={fleet} />}
      </Read>
    </>
  );
}
