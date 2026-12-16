"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** How often the page reads the inbox again while runs are still going. */
export const REFRESH_MS = 3_000;

/**
 * Refreshes the page every few seconds while `active` (a document is still being read),
 * so each row moves on as its run finishes. Renders nothing.
 */
export function AutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}
