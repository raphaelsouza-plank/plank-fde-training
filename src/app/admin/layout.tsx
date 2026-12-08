import { Suspense } from "react";

import { AdminNav, AdminNavList } from "./admin-nav";

/** Every /admin page: a sidebar of admin sections beside the page's content. */
export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <div className="mx-auto grid w-full max-w-5xl flex-1 gap-8 px-6 py-10 md:grid-cols-[12rem_1fr]">
      <aside>
        {/* usePathname suspends under dynamic segments; show the plain list meanwhile. */}
        <Suspense fallback={<AdminNavList />}>
          <AdminNav />
        </Suspense>
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
