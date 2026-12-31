import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createFakeProvider,
  embeddingDimensions,
  type AiErrorCode,
  type AiProvider,
} from "@/shared/ai";
import { getDb, getPool } from "@/shared/db/client";
import { chunks, documents, usageDaily } from "@/shared/db/schema";
import { ok } from "@/shared/lib/result";

import { createTestDatabase } from "../../../../tests/support/database";
import { closePool } from "../../../../tests/support/pool";
import { searchChunks } from "../index";
import { findSimilarChunks } from "./search-chunks";

// The search against real pgvector, with rows and vectors made by hand.

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("AI_PROVIDER", "fake");
  // Empty counts as unset, so that the default applies.
  vi.stubEnv("RETRIEVAL_TOP_K", "");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await getDb().delete(documents);
});

afterAll(async () => {
  await closePool();
  vi.unstubAllEnvs();
  await database?.drop();
});

/** A unit vector whose cosine similarity to the question is `similarity`. */
function vectorAt(similarity: number): number[] {
  const vector = new Array<number>(embeddingDimensions).fill(0);
  vector[0] = similarity;
  vector[1] = Math.sqrt(1 - similarity ** 2);
  return vector;
}

const questionVector = vectorAt(1);
const usage = { inputTokens: 7, outputTokens: 0 };

const provider: AiProvider = {
  ...createFakeProvider(),
  embed: async () => ok({ vectors: [questionVector], usage }),
};

type Row = { page: number; similarity: number; content?: string };

/** The rows take their positions from their order. */
async function addDocument(
  name: string,
  rows: Row[],
  values: Partial<typeof documents.$inferInsert> = {},
): Promise<string> {
  const [{ id }] = await getDb()
    .insert(documents)
    .values({ name, status: "ready", ...values })
    .returning({ id: documents.id });

  if (rows.length > 0) {
    await getDb()
      .insert(chunks)
      .values(
        rows.map(({ page, similarity, content }, position) => ({
          documentId: id,
          page,
          position,
          content: content ?? `${name} ${position}`,
          embedding: vectorAt(similarity),
        })),
      );
  }

  return id;
}

async function search(topK = 5, question = "a question") {
  const result = await findSimilarChunks(question, { provider, topK });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const contents = async (topK?: number) =>
  (await search(topK)).chunks.map((chunk) => chunk.content);

/** Each on its own page, so that no continuation applies. */
const onOwnPages = (...similarities: number[]) =>
  similarities.map((similarity, index) => ({
    page: index * 2 + 1,
    similarity,
  }));

describe("the closest chunks", () => {
  it("returns the K closest, the closest first, with their fields", async () => {
    await addDocument("a.pdf", onOwnPages(0.2, 0.9, 0.5));
    await addDocument("b.pdf", onOwnPages(0.7, 0.3, 0.8, 0.1));

    const { chunks: found, usage: used } = await search(3);

    const stored = await getDb().select().from(chunks);
    const idOf = (content: string) =>
      stored.find((chunk) => chunk.content === content)?.id;
    expect(found).toEqual(
      [
        ["a.pdf 1", "a.pdf", 3, 0.9],
        ["b.pdf 2", "b.pdf", 5, 0.8],
        ["b.pdf 0", "b.pdf", 1, 0.7],
      ].map(([content, documentName, page, similarity]) => ({
        chunkId: idOf(content as string),
        documentName,
        page,
        content,
        similarity: expect.closeTo(similarity as number, 6),
      })),
    );
    expect(used).toEqual(usage);
  });

  it("gives 1 - distance, down to -1 for the opposite vector", async () => {
    await addDocument("a.pdf", onOwnPages(1, 0, -1));

    const { chunks: found } = await search();

    expect(found.map((chunk) => chunk.similarity)).toEqual([
      expect.closeTo(1, 6),
      expect.closeTo(0, 6),
      expect.closeTo(-1, 6),
    ]);
  });

  it("applies no similarity threshold", async () => {
    await addDocument("a.pdf", onOwnPages(-0.9, -0.8));

    expect(await contents()).toEqual(["a.pdf 1", "a.pdf 0"]);
  });

  it("orders equal distances by document id, then position", async () => {
    const same = [
      { page: 1, similarity: 0.5 },
      { page: 1, similarity: 0.5 },
    ];
    // Inserted last id first, so that insertion order does not give the result.
    await addDocument("third.pdf", same, {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    });
    await addDocument("second.pdf", same, {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });
    await addDocument("first.pdf", same, {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });
    // Rewritten rows move to the end of the table.
    await getDb().execute(
      "update chunks set content = content where position = 0",
    );

    expect(await contents(5)).toEqual([
      "first.pdf 0",
      "first.pdf 1",
      "second.pdf 0",
      "second.pdf 1",
      "third.pdf 0",
    ]);
  });

  it.each(["processing", "failed"] as const)(
    "never returns the chunks of a %s document",
    async (status) => {
      await addDocument("ready.pdf", onOwnPages(0.1));
      await addDocument("hidden.pdf", onOwnPages(0.9, 0.8), { status });

      expect(await contents()).toEqual(["ready.pdf 0"]);
    },
  );

  it.each([
    ["there is no document", async () => {}],
    [
      "no document is ready",
      async () => {
        await addDocument("a.pdf", onOwnPages(0.9), { status: "failed" });
        await addDocument("b.pdf", onOwnPages(0.9), { status: "processing" });
      },
    ],
  ])("returns an empty list and the usage when %s", async (_case, arrange) => {
    await arrange();

    expect(await findSimilarChunks("a question", { provider, topK: 5 })).toEqual(
      ok({ chunks: [], usage }),
    );
  });
});

describe("continuation on the next page", () => {
  it("adds the first chunk of the next page, last, as K + 1", async () => {
    await addDocument("a.pdf", [
      { page: 1, similarity: 0.9 },
      { page: 2, similarity: 0.1 },
      { page: 2, similarity: 0.05 },
    ]);
    await addDocument("b.pdf", onOwnPages(0.8));

    const { chunks: found } = await search(2);

    expect(found).toEqual([
      expect.objectContaining({ content: "a.pdf 0", page: 1 }),
      expect.objectContaining({ content: "b.pdf 0", page: 1 }),
      {
        chunkId: expect.any(String),
        documentName: "a.pdf",
        page: 2,
        content: "a.pdf 1",
        similarity: expect.closeTo(0.1, 6),
      },
    ]);
  });

  it("looks only at the best match", async () => {
    await addDocument("a.pdf", onOwnPages(0.9));
    await addDocument("b.pdf", [
      { page: 1, similarity: 0.8 },
      { page: 2, similarity: 0.1 },
    ]);

    expect(await contents(2)).toEqual(["a.pdf 0", "b.pdf 0"]);
  });

  it("does not return the next chunk twice when it is among the K", async () => {
    await addDocument("a.pdf", [
      { page: 1, similarity: 0.9 },
      { page: 2, similarity: 0.8 },
    ]);
    await addDocument("b.pdf", onOwnPages(0.5));

    expect(await contents(3)).toEqual(["a.pdf 0", "a.pdf 1", "b.pdf 0"]);
  });

  it.each([
    [
      "the best match is not the last chunk of its page",
      [
        { page: 1, similarity: 0.9 },
        { page: 1, similarity: 0.1 },
        { page: 2, similarity: 0.1 },
      ],
    ],
    ["there is no next page", [{ page: 1, similarity: 0.9 }]],
    [
      "the next page has no chunks",
      [
        { page: 1, similarity: 0.9 },
        { page: 3, similarity: 0.1 },
      ],
    ],
  ])("adds nothing when %s", async (_case, rows) => {
    await addDocument("a.pdf", rows);
    // Its chunks, on page 2, must not stand in for the ones that are missing.
    await addDocument("b.pdf", [
      { page: 2, similarity: 0.5 },
      { page: 2, similarity: 0.4 },
    ]);

    expect(await contents(1)).toEqual(["a.pdf 0"]);
  });
});

describe("searchChunks", () => {
  it("embeds the question and returns 5 chunks by default", async () => {
    await addDocument("a.pdf", onOwnPages(0.6, 0.5, 0.4, 0.3, 0.2, 0.1));
    const fake = await createFakeProvider().embed(["a question"]);
    if (!fake.ok) throw new Error(fake.error.code);

    const result = await searchChunks("a question");

    expect(result).toMatchObject({
      ok: true,
      value: { usage: fake.value.usage },
    });
    expect(result.ok && result.value.chunks).toHaveLength(5);
  });

  it("takes K from RETRIEVAL_TOP_K", async () => {
    await addDocument("a.pdf", onOwnPages(0.6, 0.5, 0.4));
    vi.stubEnv("RETRIEVAL_TOP_K", "2");
    // The configuration is cached by the module.
    vi.resetModules();
    const fresh = await import("../index");

    const result = await fresh.searchChunks("a question");

    expect(result.ok && result.value.chunks).toHaveLength(2);
    vi.stubEnv("RETRIEVAL_TOP_K", "");
  });
});

it.each<AiErrorCode>([
  "RATE_LIMITED",
  "QUOTA_EXHAUSTED",
  "TIMEOUT",
  "UNAVAILABLE",
  "INVALID_REQUEST",
])("returns %s when the embedding fails with it", async (code) => {
  const failing = createFakeProvider({ embedError: code });

  expect(
    await findSimilarChunks("a question", { provider: failing, topK: 5 }),
  ).toEqual({ ok: false, error: { code, message: expect.any(String) } });
});

it("passes its signal to the embedding call", async () => {
  const embed = vi.fn(provider.embed);
  const { signal } = new AbortController();

  await findSimilarChunks(
    "a question",
    { provider: { ...provider, embed }, topK: 5 },
    signal,
  );

  expect(embed).toHaveBeenCalledWith(["a question"], signal);
});

it("binds the vector and every value as parameters", async () => {
  await addDocument("a.pdf", [
    { page: 1, similarity: 0.9 },
    { page: 2, similarity: 0.1 },
  ]);
  const query = vi.spyOn(getPool(), "query");

  await search(1);

  const calls = query.mock.calls as unknown as [{ text: string }, unknown[]][];
  expect(calls).toHaveLength(2);
  for (const [{ text }, values] of calls) {
    expect(text).toContain("<=> $");
    expect(text).not.toContain("[1,0");
    expect(text).not.toContain("'ready'");
    expect(values).toContain(JSON.stringify(questionVector));
    expect(values).toContain("ready");
  }
});

describe("logs", () => {
  const question = "secret question";

  /** The lines written by one call. */
  async function logged(run: () => Promise<unknown>) {
    let output = "";
    const capture = (chunk: unknown) => {
      output += String(chunk);
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
    await run();
    vi.restoreAllMocks();

    expect(output).not.toContain("secret");
    return output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  }

  it("hold counts and durations, never the question or content", async () => {
    await addDocument("secret-name.pdf", [
      { page: 1, similarity: 0.9, content: "secret text" },
      { page: 2, similarity: 0.1, content: "secret continuation" },
    ]);

    const lines = await logged(() => search(1, question));

    expect(lines).toEqual([
      expect.objectContaining({
        msg: "Chunks searched",
        chunkCount: 2,
        inputTokens: 7,
        embedMs: expect.any(Number),
        durationMs: expect.any(Number),
      }),
    ]);
  });

  it("hold nothing of a search that its caller cancelled", async () => {
    let output = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    });

    const result = await searchChunks(question, AbortSignal.abort());

    vi.restoreAllMocks();
    expect(result).toMatchObject({
      ok: false,
      error: { code: "UNAVAILABLE" },
    });
    expect(output).toBe("");
  });

  it("hold the code of a failed embedding, never the question", async () => {
    const failing = createFakeProvider({ embedError: "UNAVAILABLE" });

    const lines = await logged(() =>
      findSimilarChunks(question, { provider: failing, topK: 5 }),
    );

    expect(lines).toEqual([
      expect.objectContaining({
        msg: "Chunk search failed",
        errorCode: "UNAVAILABLE",
        durationMs: expect.any(Number),
      }),
    ]);
  });
});

describe("the monthly cap", () => {
  it("is neither checked nor counted by searchChunks", async () => {
    // Above the default cap of $3.
    await getDb()
      .insert(usageDaily)
      .values({
        date: new Date().toISOString().slice(0, 10),
        subject: "global",
        costMicros: 4_000_000,
      });
    const before = await getDb().select().from(usageDaily);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    const result = await searchChunks("a question");

    expect(result.ok).toBe(true);
    expect(await getDb().select().from(usageDaily)).toEqual(before);
  });
});
