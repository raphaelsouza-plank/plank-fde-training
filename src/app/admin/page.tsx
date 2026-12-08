import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Admin",
  description:
    "Manage WorkBot: an overview of requests, the request list and settings.",
  path: "/admin",
});

export default function AdminPage() {
  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Manage WorkBot from here. Pick a section from the sidebar.
      </p>
    </main>
  );
}
