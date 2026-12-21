"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentProps } from "react";

/**
 * A main navigation link marked `aria-current="page"` when its href is the path on
 * screen or a parent of it. A client component only to read the pathname, which is
 * null outside the App Router: then nothing is marked.
 */
export function HeaderLink({
  href,
  ...props
}: ComponentProps<typeof Link> & { href: string }) {
  const pathname = usePathname();
  const current =
    pathname !== null && (pathname === href || pathname.startsWith(`${href}/`));

  return (
    <Link href={href} aria-current={current ? "page" : undefined} {...props} />
  );
}
