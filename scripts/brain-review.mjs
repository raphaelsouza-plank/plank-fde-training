// Reports the brain's notes due for review: every note in brain/README.md's index whose
// Reviewed date is 90 or more days old, oldest first. `node scripts/brain-review.mjs`
// prints one line per due note, or that none is, and always exits 0: a note past its
// review is a task for a person, not a reason to fail CI (brain/README.md, Retention).

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REVIEW_DAYS = 90;
const DAY_MS = 86_400_000;

/** A YYYY-MM-DD date as UTC milliseconds, or null when it isn't a real day. */
function dayOf(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10) === date ? ms : null;
}

/**
 * The index's notes reviewed 90 or more days before `today` (YYYY-MM-DD), oldest first,
 * as { note, days }. Throws, naming the note, on a Reviewed date that isn't a real day.
 */
export function due(index, today) {
  const now = dayOf(today);
  if (now === null) throw new Error(`today, ${today}, is not a real day`);
  // The same row shape scripts/brain.test.ts reads: | [Title](note) | … | Reviewed |
  const rows = index.matchAll(
    /^\| \[[^\]]+\]\(([^)]+)\)\s*\|[^|]*\|\s*([^|]*?)\s*\|$/gm,
  );
  return [...rows]
    .map(([, note, reviewed]) => {
      const day = dayOf(reviewed);
      if (day === null) {
        throw new Error(
          `${note}: its Reviewed date, ${reviewed}, is not a real day`,
        );
      }
      return { note, days: Math.round((now - day) / DAY_MS) };
    })
    .filter(({ days }) => days >= REVIEW_DAYS)
    .sort((a, b) => b.days - a.days);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const index = readFileSync(path.join(ROOT, "brain", "README.md"), "utf8");
  const today = new Date().toISOString().slice(0, 10);
  const notes = due(index, today);
  console.log(
    notes.length
      ? notes.map(({ note, days }) => `${days} days: brain/${note}`).join("\n")
      : "No note is due for review.",
  );
}
