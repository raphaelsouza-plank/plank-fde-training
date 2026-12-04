import type { Metadata } from "next";

import { config } from "@/lib/config";

export const SITE_NAME = "WorkBot";
export const SITE_DESCRIPTION =
  "WorkBot automates the workflows that run between your teams, from intake to approval.";

/**
 * Absolute origin that relative metadata URLs (canonical links, og:url, og:image)
 * resolve against: the production domain on Vercel, localhost on your machine.
 */
export function siteUrl(): URL {
  const host = config.deployment.productionUrl;
  return new URL(host ? `https://${host}` : "http://localhost:3000");
}

type PageMetadataOptions = {
  /** Page title without the site name; omit for the home page. */
  title?: string;
  description: string;
  /** Path of the page, e.g. "/settings": used for the canonical and og:url. */
  path: string;
};

/**
 * Complete metadata for one page. Next.js replaces a parent's `openGraph` and
 * `twitter` objects instead of merging them, so each page gets the full set here.
 * Share images are left out on purpose: the generated opengraph-image applies to
 * every page that does not set its own.
 */
export function pageMetadata({
  title,
  description,
  path,
}: PageMetadataOptions): Metadata {
  const fullTitle = title ? `${title} · ${SITE_NAME}` : SITE_NAME;

  return {
    ...(title && { title }),
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      locale: "en_US",
      url: path,
      title: fullTitle,
      description,
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description,
    },
  };
}
