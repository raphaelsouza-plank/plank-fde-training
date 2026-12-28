import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { customer } from "@/lib/customer";

// Title and description only, with no canonical link: a missing page should not
// present itself as a real URL. (It still inherits the root segment's generic share
// image, which is harmless.)
export const metadata: Metadata = {
  title: "Page not found",
  description: `This page does not exist on ${customer.assistant}.`,
};

// Shown for any URL that matches no route, and wherever notFound() is called. It
// renders inside the root layout, so the site header stays available. Next.js sends
// it with a 404 status and a noindex robots tag.
export default function NotFound() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-6 py-24 text-center">
      <p className="font-mono text-sm font-medium text-muted-foreground">404</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">
        Page not found
      </h1>
      <p className="mt-4 max-w-md text-pretty text-muted-foreground">
        The page you are looking for does not exist or has moved. Check the
        address, or head back to the start.
      </p>
      <Link href="/" className={`mt-8 ${buttonVariants({ size: "lg" })}`}>
        <ArrowLeft aria-hidden data-icon="inline-start" />
        Back to home
      </Link>
    </main>
  );
}
