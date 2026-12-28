import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { TEAM_LABELS, TEAMS } from "@/lib/requests";
import {
  requestsHref,
  STATUS_LABELS,
  STATUSES,
  type RequestFilters as Filters,
} from "@/lib/request-model";

/**
 * A row of links per filter. Each link is the address of the list with that one
 * filter changed and the other kept, so every filtered list can be shared or bookmarked.
 */
export function RequestFilters({ filters }: { filters: Filters }) {
  return (
    <div className="flex flex-col gap-2">
      <FilterRow
        label="Team"
        options={TEAMS.map((team) => ({
          label: TEAM_LABELS[team],
          href: requestsHref({ ...filters, team }),
          current: filters.team === team,
        }))}
        all={{
          href: requestsHref({ ...filters, team: undefined }),
          current: !filters.team,
        }}
      />
      <FilterRow
        label="Status"
        options={STATUSES.map((status) => ({
          label: STATUS_LABELS[status],
          href: requestsHref({ ...filters, status }),
          current: filters.status === status,
        }))}
        all={{
          href: requestsHref({ ...filters, status: undefined }),
          current: !filters.status,
        }}
      />
    </div>
  );
}

type Option = { label: string; href: string; current: boolean };

function FilterRow({
  label,
  options,
  all,
}: {
  label: string;
  options: Option[];
  all: Omit<Option, "label">;
}) {
  return (
    <nav
      aria-label={`Filter by ${label.toLowerCase()}`}
      className="flex flex-wrap items-center gap-1"
    >
      <span className="w-14 text-sm text-muted-foreground">{label}</span>
      {[{ label: "All", ...all }, ...options].map((option) => (
        <Link
          key={option.label}
          href={option.href}
          aria-current={option.current ? "page" : undefined}
          className={buttonVariants({
            variant: option.current ? "secondary" : "ghost",
            size: "sm",
          })}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}
