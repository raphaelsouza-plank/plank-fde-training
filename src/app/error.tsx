"use client";

import { RotateCcw } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";

import { Button, buttonVariants } from "@/components/ui/button";

/**
 * The app's error boundary: shown in place of a page that throws while rendering, inside
 * the root layout, so the header and footer stay. It never shows the error's message,
 * which can hold server details; errors from the server carry a `digest` instead, which
 * matches the server log. A Client Component, as error boundaries must be.
 */
export default function ErrorBoundary({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const digest =
    error instanceof Error &&
    "digest" in error &&
    typeof error.digest === "string"
      ? error.digest
      : null;

  return (
    <main
      role="alert"
      className="flex flex-1 flex-col items-center justify-center px-6 py-24 text-center"
    >
      <p className="font-mono text-sm font-medium text-muted-foreground">
        Error
      </p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">
        Something went wrong
      </h1>
      <p className="mt-4 max-w-md text-pretty text-muted-foreground">
        This page could not load. It may be a passing problem, so try again, or
        head back to the start.
      </p>
      {digest && (
        <p className="mt-4 font-mono text-xs text-muted-foreground">
          Error ID: {digest}
        </p>
      )}
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Button size="lg" onClick={() => retry()}>
          <RotateCcw aria-hidden data-icon="inline-start" />
          Try again
        </Button>
        <Link
          href="/"
          className={buttonVariants({ size: "lg", variant: "outline" })}
        >
          Back to home
        </Link>
      </div>
    </main>
  );
}
