import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EMBEDDING_DIMENSIONS,
  EmbeddingError,
  getEmbedder,
  voyageEmbedder,
  VOYAGE_MODEL,
} from "./embeddings";

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A fake Voyage endpoint: answers each request with one vector per input. */
function fakeVoyage(
  answer: (input: string[]) => Response = (input) =>
    Response.json({
      data: input.map((_, index) => ({
        index,
        embedding: new Array(EMBEDDING_DIMENSIONS).fill(index),
      })),
    }),
) {
  const requests: {
    url: string;
    init: RequestInit;
    body: Record<string, unknown>;
  }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    requests.push({ url, init, body });
    return answer(body.input as string[]);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requests };
}

describe("getEmbedder", () => {
  it("is voyage-3.5 only when VOYAGE_API_KEY is set", () => {
    vi.stubEnv("VOYAGE_API_KEY", undefined);
    expect(getEmbedder()).toBeNull();

    vi.stubEnv("VOYAGE_API_KEY", "pa-test");
    expect(getEmbedder()).toMatchObject({
      model: "voyage-3.5",
      dimensions: 1024,
    });
  });
});

describe("voyageEmbedder", () => {
  it("posts the texts to Voyage with the key, the model, the input type and 1024 dimensions", async () => {
    const voyage = fakeVoyage();

    const vectors = await voyageEmbedder("pa-test", {
      fetch: voyage.fetch,
    }).embed(["one", "two"], "query");

    expect(vectors).toHaveLength(2);
    expect(vectors[1]).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(voyage.requests).toHaveLength(1);
    const [request] = voyage.requests;
    expect(request!.url).toBe("https://api.voyageai.com/v1/embeddings");
    expect(request!.init.headers).toMatchObject({
      Authorization: "Bearer pa-test",
    });
    expect(request!.body).toEqual({
      input: ["one", "two"],
      model: VOYAGE_MODEL,
      input_type: "query",
      output_dimension: 1024,
    });
  });

  it("sends large inputs in batches of 64, keeping their order", async () => {
    const voyage = fakeVoyage();
    const texts = Array.from({ length: 130 }, (_, index) => `text ${index}`);

    const vectors = await voyageEmbedder("pa-test", {
      fetch: voyage.fetch,
    }).embed(texts, "document");

    expect(
      voyage.requests.map((request) => (request.body.input as string[]).length),
    ).toEqual([64, 64, 2]);
    expect(vectors).toHaveLength(130);
    expect(vectors[64]![0]).toBe(0);
    expect(vectors[65]![0]).toBe(1);
  });

  it("throws an EmbeddingError for an error status or a wrong-sized answer", async () => {
    const failing = fakeVoyage(() => new Response("bad key", { status: 401 }));
    await expect(
      voyageEmbedder("pa-test", { fetch: failing.fetch }).embed(["x"], "query"),
    ).rejects.toThrow(new EmbeddingError("Voyage AI answered 401: bad key"));

    const small = fakeVoyage((input) =>
      Response.json({
        data: input.map((_, index) => ({ index, embedding: [1, 2, 3] })),
      }),
    );
    await expect(
      voyageEmbedder("pa-test", { fetch: small.fetch }).embed(["x"], "query"),
    ).rejects.toThrow("not of 1024 dimensions");
  });

  it("throws an EmbeddingError for a 200 that isn't JSON or lacks embeddings", async () => {
    const notJson = voyageEmbedder("pa-test", {
      fetch: fakeVoyage(() => new Response("oops", { status: 200 })).fetch,
    });
    await expect(notJson.embed(["x"], "query")).rejects.toBeInstanceOf(
      EmbeddingError,
    );

    const noEmbedding = voyageEmbedder("pa-test", {
      fetch: fakeVoyage(() => Response.json({ data: [{ index: 0 }] })).fetch,
    });
    await expect(noEmbedding.embed(["x"], "query")).rejects.toBeInstanceOf(
      EmbeddingError,
    );
  });
});
