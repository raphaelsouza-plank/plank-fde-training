import { connection } from "next/server";
import { Suspense } from "react";

import { permits } from "@/lib/auth";
import { pageMetadata } from "@/lib/metadata";
import { requireUser } from "@/lib/require-user";
import { listSheets } from "@/lib/sheets";

import { SheetUpload } from "./sheet-upload";
import { SheetsTable } from "./sheets-table";

export const metadata = pageMetadata({
  title: "Sheets",
  description:
    "Spreadsheets read into typed columns, with their totals checked against the sums.",
  path: "/admin/sheets",
});

/** The sheets, for a viewer or above; the upload only for an agent or above. */
export default async function SheetsPage() {
  const user = await requireUser("viewer");
  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Sheets</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Excel workbooks read from their first worksheet: each column gets a name
        ready for SQL and one type, and a Total row is checked against the sums
        of its columns. Each sheet is kept for 30 days.
      </p>
      {permits(user, "agent") ? (
        <div className="mt-6">
          <SheetUpload />
        </div>
      ) : null}
      <Suspense
        fallback={
          <p className="mt-6 text-sm text-muted-foreground">Loading…</p>
        }
      >
        <Sheets />
      </Suspense>
    </main>
  );
}

async function Sheets() {
  await connection();
  return <SheetsTable sheets={await listSheets()} />;
}
