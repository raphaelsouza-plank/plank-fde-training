import { DocumentFields } from "@/components/document-fields";
import { type StoredDocument } from "@/lib/documents";
import { type ReadPath } from "@/lib/extract";
import { customer } from "@/lib/customer";

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "UTC",
});

/** How the model read a document, as the page says it. */
const PATH_LABELS: Record<ReadPath, string> = {
  text: "read from its text",
  file: "read from the file itself",
};

/**
 * The Documents section of a request's page: each document the request was filed from,
 * with its name, how and when the assistant read it and its record field by field (DocumentFields),
 * the doubtful fields marked Check. Nothing when the request has no documents.
 */
export function DocumentsSection({
  documents,
}: {
  documents: StoredDocument[];
}) {
  if (documents.length === 0) return null;
  return (
    <section aria-labelledby="documents-heading" className="mt-10">
      <h2 id="documents-heading" className="text-lg font-medium">
        Documents
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        What {customer.assistant} read from the document this request was filed
        from. Check the fields it marks before you act on them.
      </p>
      <ul className="mt-4 flex flex-col gap-6">
        {documents.map((document) => (
          <li
            key={document.id}
            className="flex flex-col gap-3 rounded-lg border border-border p-4"
          >
            <p className="text-sm text-muted-foreground">
              <span className="font-medium break-words text-foreground">
                {document.name}
              </span>{" "}
              · {document.path ? `${PATH_LABELS[document.path]} on` : "read"}{" "}
              <time dateTime={document.createdAt.toISOString()}>
                {DATE_FORMAT.format(document.createdAt)} UTC
              </time>
            </p>
            <DocumentFields
              type={document.type}
              data={document.data}
              confidence={document.confidence}
              review={document.review}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
