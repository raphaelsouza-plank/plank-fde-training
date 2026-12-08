import { Workflow } from "lucide-react";
import Link from "next/link";

import { config } from "@/lib/config";
import { SITE_NAME } from "@/lib/metadata";

const LINKS = [
  { href: "/", label: "Home" },
  { href: "/admin/settings", label: "Settings" },
  // A JSON endpoint, not a page: linked with a plain <a> below.
  { href: "/api/health", label: "Health check", external: true },
];

/**
 * Bottom of every page: the WorkBot mark, site links and the build being served.
 * `mt-auto` pins it to the bottom of the viewport on short pages, since the body is
 * a flex column.
 */
export function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-border">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-8 text-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-2 font-semibold tracking-tight">
            <Workflow aria-hidden className="size-4" />
            {SITE_NAME}
          </span>
          <span className="text-muted-foreground">
            Workflows that run between your teams.
          </span>
        </div>

        <nav aria-label="Footer">
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            {LINKS.map(({ href, label, external }) => (
              <li key={href}>
                {external ? (
                  <a
                    href={href}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    {label}
                  </a>
                ) : (
                  <Link
                    href={href}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    {label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </nav>

        <p className="font-mono text-xs text-muted-foreground">
          {`Build ${config.commit} · ${config.environment}`}
        </p>
      </div>
    </footer>
  );
}
