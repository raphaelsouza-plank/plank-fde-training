/** How many of the last runs a sparkline draws. */
export const SPARK_RUNS = 20;

const WIDTH = 120;
const HEIGHT = 28;

/**
 * The last SPARK_RUNS means, oldest to newest, as a line on a 0 to 1 scale, with a dot
 * on the newest. Fewer than 2 means draw nothing to compare, so the label says so.
 */
export function Sparkline({
  means,
  label,
}: {
  means: readonly number[];
  label: string;
}) {
  const last = means.slice(-SPARK_RUNS);
  if (last.length < 2) {
    return (
      <span className="text-xs text-muted-foreground">
        {last.length === 0 ? "No runs yet" : "One run so far"}
      </span>
    );
  }
  const step = WIDTH / (last.length - 1);
  const points = last.map(
    (mean, i) => [i * step, HEIGHT - mean * HEIGHT] as const,
  );
  const [x, y] = points.at(-1)!;
  return (
    <svg
      role="img"
      aria-label={`${label}: the last ${last.length} means, from ${last[0]!.toFixed(2)} to ${last.at(-1)!.toFixed(2)}`}
      viewBox={`-3 -3 ${WIDTH + 6} ${HEIGHT + 6}`}
      width={WIDTH + 6}
      height={HEIGHT + 6}
      className="text-primary"
    >
      <polyline
        points={points.map((p) => p.join(",")).join(" ")}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinejoin="round"
      />
      <circle cx={x} cy={y} r={2.5} fill="currentColor" />
    </svg>
  );
}
