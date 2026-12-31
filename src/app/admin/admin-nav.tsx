"use client";

import {
  Bot,
  ChartLine,
  Database,
  FileStack,
  Inbox,
  LayoutDashboard,
  MessageSquareText,
  MessagesSquare,
  ReceiptText,
  Settings,
  Sheet,
  Ticket,
  Users,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { ENTITY_PAGES } from "@/lib/generated/pages";
import { cn } from "@/lib/utils";

type NavLink = { href: string; label: string; icon: LucideIcon };

/** The admin sections, in sidebar order. */
export const ADMIN_LINKS: NavLink[] = [
  { href: "/admin", label: "Overview", icon: LayoutDashboard },
  { href: "/requests", label: "Requests", icon: Inbox },
  { href: "/admin/inbox", label: "Inbox", icon: FileStack },
  { href: "/admin/sheets", label: "Sheets", icon: Sheet },
  { href: "/admin/tickets", label: "Tickets", icon: Ticket },
  { href: "/admin/channels", label: "Channels", icon: MessagesSquare },
  { href: "/admin/assistant", label: "Assistant", icon: Bot },
  { href: "/admin/prompts", label: "Prompts", icon: MessageSquareText },
  { href: "/admin/traces", label: "Traces", icon: ReceiptText },
  { href: "/admin/evals", label: "Evals", icon: ChartLine },
  // The generated entities' pages (pnpm generate), each with the same icon.
  ...ENTITY_PAGES.map((page) => ({ ...page, icon: Database })),
  { href: "/admin/users", label: "Users", icon: Users },
  { href: "/admin/settings", label: "Settings", icon: Settings },
];

/**
 * The admin sidebar, with the current section marked. A client component only to read
 * the pathname; the layout renders AdminNavList (nothing marked) while it loads.
 */
export function AdminNav() {
  const pathname = usePathname();
  const current = ADMIN_LINKS.find(({ href }) =>
    href === "/admin"
      ? pathname === href
      : pathname === href || pathname.startsWith(`${href}/`),
  );

  return <AdminNavList current={current?.href} />;
}

/** The sidebar links; `current` is the href of the section to mark, if any. */
export function AdminNavList({ current }: { current?: string }) {
  return (
    <nav aria-label="Admin">
      <ul className="flex gap-1 overflow-x-auto md:flex-col">
        {ADMIN_LINKS.map(({ href, label, icon: Icon }) => (
          <li key={href}>
            <Link
              href={href}
              aria-current={href === current ? "page" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground",
                href === current && "bg-muted font-medium text-foreground",
              )}
            >
              <Icon aria-hidden className="size-4" />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
