import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ingestDocument, searchChunks } from "@/features/knowledge";

import { createTestDatabase } from "./support/database";
import { noteRows } from "./support/fixtures-note";
import { closePool } from "./support/pool";

// The demo documents imported with the fake provider, which matches shared words
// only: the passages of fixtures/README.md are searched, not its questions.

const names = [
  "refund-policy.pdf",
  "shipping-policy.pdf",
  "warranty-policy.pdf",
  "account-help.pdf",
];

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("AI_PROVIDER", "fake");
  // Empty counts as unset, so that the default applies.
  vi.stubEnv("RETRIEVAL_TOP_K", "");

  for (const name of names) {
    const bytes = readFileSync(
      new URL(`../fixtures/${name}`, import.meta.url),
    );
    const imported = await ingestDocument({ name, bytes });
    if (!imported.ok) throw new Error(imported.error.code);
  }
});

afterAll(async () => {
  await closePool();
  vi.unstubAllEnvs();
  await database?.drop();
});

// Without spaces, so that a line break of the PDF does not matter.
const squeezed = (text: string) => text.replace(/\s+/g, "");

describe("search in the demo documents", () => {
  const passages = noteRows("Answerable questions").map(
    ([, file, pages, passage]) => ({ file, pages, passage }),
  );

  it.each(passages)(
    "finds $file, page $pages, for: $passage",
    async ({ file, pages, passage }) => {
      const result = await searchChunks(passage);

      if (!result.ok) throw new Error(result.error.code);
      const [first, last = first] = pages.split("-").map(Number);
      const expected = Array.from({ length: last - first + 1 }, (_, index) =>
        result.value.chunks.find(
          (chunk) =>
            chunk.documentName === file && chunk.page === first + index,
        ),
      );
      expect(expected).not.toContain(undefined);
      // The passage is in the chunks of those pages, footers aside.
      const content = squeezed(
        expected.map((chunk) => chunk!.content).join(" "),
      );
      expect(content).toContain(squeezed(passage));
    },
  );
});
