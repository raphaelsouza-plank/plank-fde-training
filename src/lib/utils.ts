export { cn } from "cn";

/** A date to the minute in UTC, as 2026-12-29 09:30, for the admin lists. */
export const utcMinute = (date: Date) =>
  date.toISOString().slice(0, 16).replace("T", " ");
