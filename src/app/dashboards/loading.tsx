/** Shown while the page checks who is signed in (src/lib/require-user.ts) and reads its data. */
export default function Loading() {
  return (
    <p className="mx-auto w-full max-w-5xl px-6 py-16 text-sm text-muted-foreground">
      Loading…
    </p>
  );
}
