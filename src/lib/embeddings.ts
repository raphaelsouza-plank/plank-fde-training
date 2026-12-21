import "server-only";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the scripts.
import { config } from "./config.ts";

/**
 * Embeddings for knowledge search: Voyage AI's voyage-3.5, called with `fetch`, only
 * when VOYAGE_API_KEY is set. Without a key there is no embedder, and search matches
 * words only.
 */

/**
 * The embedding size the schema stores: the `chunks.embedding` column is
 * `vector(1024)`, voyage-3.5's default. A model of another size needs a column of that
 * size, so an embedder whose `dimensions` differ is refused.
 */
export const EMBEDDING_DIMENSIONS = 1024;

/** Turns texts into vectors: documents when indexing, the question when searching. */
export type Embedder = {
  model: string;
  dimensions: number;
  embed(texts: string[], kind: "document" | "query"): Promise<number[][]>;
};

export const VOYAGE_MODEL = "voyage-3.5";
const VOYAGE_URL = "https://api.voyageai.com/v1/embeddings";
/** Texts per request; Voyage takes up to 1,000, smaller batches keep requests short. */
const BATCH = 64;

export class EmbeddingError extends Error {
  override name = "EmbeddingError";
}

/** voyage-3.5 through Voyage's embeddings endpoint, with `apiKey`. */
export function voyageEmbedder(
  apiKey: string,
  options: { fetch?: typeof fetch } = {},
): Embedder {
  const send = options.fetch ?? fetch;
  return {
    model: VOYAGE_MODEL,
    dimensions: EMBEDDING_DIMENSIONS,
    async embed(texts, kind) {
      const vectors: number[][] = [];
      for (let start = 0; start < texts.length; start += BATCH) {
        const input = texts.slice(start, start + BATCH);
        const response = await send(VOYAGE_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            input,
            model: VOYAGE_MODEL,
            input_type: kind,
            output_dimension: EMBEDDING_DIMENSIONS,
          }),
        });
        if (!response.ok) {
          throw new EmbeddingError(
            `Voyage AI answered ${response.status}: ${(await response.text()).slice(0, 200)}`,
          );
        }
        const text = await response.text();
        let body: { data?: unknown };
        try {
          body = JSON.parse(text) as { data?: unknown };
        } catch {
          throw new EmbeddingError(
            `Voyage AI answered with a body that isn't JSON: ${text.slice(0, 200)}`,
          );
        }
        if (!Array.isArray(body?.data)) {
          throw new EmbeddingError("Voyage AI's answer has no data list.");
        }
        const data = [
          ...(body.data as { embedding?: unknown; index: number }[]),
        ]
          .filter((item) => item !== null && typeof item === "object")
          .sort((a, b) => a.index - b.index);
        if (data.some((item) => !Array.isArray(item.embedding))) {
          throw new EmbeddingError(
            "Voyage AI returned an item without an embedding.",
          );
        }
        const embeddings = data.map((item) => item.embedding as number[]);
        if (
          data.length !== input.length ||
          embeddings.some((vector) => vector.length !== EMBEDDING_DIMENSIONS)
        ) {
          throw new EmbeddingError(
            `Voyage AI returned ${data.length} embeddings for ${input.length} texts, ` +
              `or not of ${EMBEDDING_DIMENSIONS} dimensions.`,
          );
        }
        vectors.push(...embeddings);
      }
      return vectors;
    },
  };
}

/** The embedder for this environment: voyage-3.5 with VOYAGE_API_KEY, or null. */
export function getEmbedder(): Embedder | null {
  const key = config.voyageApiKey;
  return key ? voyageEmbedder(key) : null;
}
