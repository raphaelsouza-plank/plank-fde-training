import type { ComponentProps } from "react";

import { Badge } from "@/components/ui/badge";
import { TEAM_LABELS } from "@/lib/requests";
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  type Priority,
  type Status,
  type Team,
} from "@/lib/request-model";

type BadgeVariant = ComponentProps<typeof Badge>["variant"];

/** Louder badges for more urgent work. */
const PRIORITY_VARIANTS: Record<Priority, BadgeVariant> = {
  urgent: "destructive",
  high: "default",
  medium: "secondary",
  low: "outline",
};

/** Open work stands out; finished work fades back. */
const STATUS_VARIANTS: Record<Status, BadgeVariant> = {
  open: "default",
  in_progress: "secondary",
  done: "outline",
};

/** A request's team, as a quiet outline badge. */
export function TeamBadge({ team }: { team: Team }) {
  return <Badge variant="outline">{TEAM_LABELS[team]}</Badge>;
}

/** A request's priority; more urgent priorities get louder badges. */
export function PriorityBadge({ priority }: { priority: Priority }) {
  return (
    <Badge variant={PRIORITY_VARIANTS[priority]}>
      {PRIORITY_LABELS[priority]}
    </Badge>
  );
}

/** A request's status; open work stands out, finished work fades back. */
export function StatusBadge({ status }: { status: Status }) {
  return (
    <Badge variant={STATUS_VARIANTS[status]}>{STATUS_LABELS[status]}</Badge>
  );
}
