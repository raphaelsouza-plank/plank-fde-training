import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { cache, Suspense } from "react";

import { permits } from "@/lib/auth";
import { pageMetadata } from "@/lib/metadata";
import { currentUser, requireUser } from "@/lib/require-user";
import { MAX_QUESTION_LENGTH } from "@/lib/sheet-questions";
import { getSheet, type StoredSheet } from "@/lib/sheets";

import { totalsText } from "../sheets-table";
import { SheetQuestion } from "./sheet-question";

/** A question runs the agent loop, which stops itself at 60 seconds. */
export const maxDuration = 120;

/** The sheet for this id, read once per request for the metadata and the page. */
const findSheet = cache(async (id: string): Promise<StoredSheet> => {
  await connection();
  const sheet = await getSheet(id);
  if (!sheet) notFound();
  return sheet;
});

/** The title names the sheet only for a signed-in caller, who may read it. */
export async function generateMetadata({
  params,
}: PageProps<"/admin/sheets/[id]">) {
  const path = `/admin/sheets/${(await params).id}`;
  const description = "A sheet's columns and totals, and questions about it.";
  if (!permits(await currentUser(), "viewer")) {
    return pageMetadata({ title: "Sheet", description, path });
  }
  const sheet = await findSheet((await params).id);
  return pageMetadata({ title: sheet.name, description, path });
}

/** One sheet, for a viewer or above: its columns and totals, and a question box. */
export default async function SheetPage({
  params,
}: PageProps<"/admin/sheets/[id]">) {
  await requireUser("viewer");
  return (
    <main>
      <Link
        href="/admin/sheets"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4" />
        All sheets
      </Link>
      <Suspense
        fallback={
          <p className="mt-6 text-sm text-muted-foreground">Loading…</p>
        }
      >
        <SheetDetails params={params} />
      </Suspense>
    </main>
  );
}

async function SheetDetails({ params }: { params: Promise<{ id: string }> }) {
  const sheet = await findSheet((await params).id);
  return (
    <>
      <h1 className="mt-4 text-2xl font-semibold tracking-tight">
        {sheet.name}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {sheet.row_count.toLocaleString("en-US")} rows from {sheet.uploaded_by}.{" "}
        {totalsText(sheet.totals)}.
      </p>
      <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs">
        {sheet.columns.map((column) => (
          <li key={column.name}>
            {column.name}{" "}
            <span className="text-muted-foreground">{column.type}</span>
          </li>
        ))}
      </ul>
      <section className="mt-8">
        <h2 className="text-lg font-semibold">Ask about it</h2>
        <p className="mt-1 mb-3 text-sm text-muted-foreground">
          The answer shows every query run on the sheet, with its rows.
        </p>
        <SheetQuestion sheetId={sheet.id} maxLength={MAX_QUESTION_LENGTH} />
      </section>
    </>
  );
}
