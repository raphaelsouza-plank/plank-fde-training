import { Generator } from "@/components/generator";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Dashboards",
  description:
    "Ask WorkBot for a page of the requests, such as a dashboard, a form or a timeline, and watch it build.",
  path: "/dashboards",
});

export default function DashboardsPage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Dashboards</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Pick an example or describe a page of the requests, and WorkBot builds
        it from the real figures.
      </p>
      <div className="mt-6">
        <Generator />
      </div>
    </main>
  );
}
