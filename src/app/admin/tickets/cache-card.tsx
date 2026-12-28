import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { type CacheSummary } from "@/lib/cache";

/** An age in ms, in the largest whole unit that fits, rounded down: 0 s, 42 s, 12 min, 3 h. */
export function formatAge(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h`;
}

/**
 * The cache over the last 24 hours: its reads, the share that were fresh hits, and the
 * median age of what they served, with the hits, stale reads and misses below.
 */
export function CacheCard({ summary }: { summary: CacheSummary }) {
  const { reads, hits, stale, misses, hitRate, medianAgeMs } = summary;
  return (
    <Card className="mt-6" aria-labelledby="cache-heading">
      <CardHeader>
        <CardTitle id="cache-heading">Cache</CardTitle>
        <CardDescription>
          Pages read_url kept, over the last 24 hours.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-3 gap-4">
          <div>
            <dt className="text-sm text-muted-foreground">Reads</dt>
            <dd className="text-2xl font-semibold tabular-nums">{reads}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">Hit rate</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {hitRate === null ? "–" : `${Math.round(hitRate * 100)}%`}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-muted-foreground">Median age</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {medianAgeMs === null ? "–" : formatAge(medianAgeMs)}
            </dd>
          </div>
        </dl>
        <p className="mt-4 text-sm text-muted-foreground">
          {reads === 0
            ? "No reads yet."
            : `${hits} fresh, ${stale} stale, ${misses} ${misses === 1 ? "miss" : "misses"}.`}
        </p>
      </CardContent>
    </Card>
  );
}
