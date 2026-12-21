/**
 * Rebuilds the knowledge search index: `pnpm knowledge:index`.
 *
 * Cuts every document in `content/knowledge/` into chunks and writes them to the
 * `chunks` table of the app's database (`DATABASE_URL`, or `.data/pg`), replacing only
 * the documents that changed. With VOYAGE_API_KEY set, each written chunk also gets a
 * voyage-3.5 embedding, which spends Voyage AI credit; without it, the index has words
 * only. The database needs the pgvector extension (PGlite and Neon have it; a local
 * Postgres needs `brew install pgvector`).
 */
import { getEmbedder } from "../src/lib/embeddings.ts";
import { indexKnowledge } from "../src/lib/knowledge.ts";

// It takes no arguments: refuse any, `--help` included, before anything is indexed.
if (process.argv.length > 2) {
  console.error(
    "Usage: pnpm knowledge:index\n" +
      "Rebuilds the knowledge search index; it takes no arguments.",
  );
  process.exit(1);
}

const embedder = getEmbedder();
let report;
try {
  report = await indexKnowledge(embedder);
} catch (error) {
  const message = (error as Error).message;
  console.error(
    /extension "vector"/.test(message)
      ? 'This Postgres has no pgvector ("vector" extension). Install it with ' +
          "`brew install pgvector` (then restart Postgres), or use the embedded database."
      : `The index couldn't be built: ${message}`,
  );
  process.exit(1);
}
console.log(
  `Indexed ${report.documents} documents into ${report.chunks} chunks, ` +
    (report.embeddings
      ? `with ${report.embeddings} embeddings.`
      : "words only (no VOYAGE_API_KEY)."),
);
console.log(
  `${report.written} written, ${report.unchanged} unchanged, ${report.removed} removed.`,
);
process.exit(0);
