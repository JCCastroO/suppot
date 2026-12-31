// The check of a finished answer (spec 08, requirements 5 and 6).

import type { RetrievedChunk } from "@/features/knowledge";

import { markers, unfinishedMarker } from "../citation-marker";
import { isNoAnswer } from "./no-answer";

/** A cited excerpt, as it is sent and saved. */
export type Source = {
  citationNumber: number;
  chunkId: string;
  documentName: string;
  page: number;
  excerpt: string;
  score: number;
};

export type CheckedAnswer = {
  outcome: "answered" | "not_found";
  content: string;
  sources: Source[];
};

export const notFoundAnswer: CheckedAnswer = {
  outcome: "not_found",
  content: "I couldn't find this in the help documents.",
  sources: [],
};

// The group keeps the markers in the parts of `split`, at the odd positions.
const citations = new RegExp(`(${markers})`);
const cutOff = new RegExp(unfinishedMarker);

// A regular expression for spaces at the end would be slow on many spaces.
function withoutSpacesAtEnd(text: string): string {
  let end = text.length;
  while (text[end - 1] === " " || text[end - 1] === "\t") end -= 1;

  return text.slice(0, end);
}

/** Joins the text on both sides of a removed marker. */
function join(before: string, after: string): string {
  const kept = withoutSpacesAtEnd(before);

  // At the start of a line or after "(", the space that follows goes and the
  // indentation stays.
  if (/(^|[\n(])$/.test(kept)) return before + after.replace(/^[ \t]+/, "");

  // Two words must not become one.
  const glued = kept !== before && /^[\p{L}\p{N}]/u.test(after);

  return `${kept}${glued ? " " : ""}${after}`;
}

/**
 * Writes each citation as `[n]` and removes the numbers that were not provided.
 * `cited` holds the numbers that stay.
 */
function checkCitations(text: string, provided: number) {
  const parts = text.split(citations);
  const cited = new Set<number>();
  let content = parts[0];

  for (let index = 1; index < parts.length; index += 2) {
    const valid = new Set(
      parts[index]
        .match(/\d+/g)!
        .map(Number)
        .filter((number) => number >= 1 && number <= provided),
    );
    const after = parts[index + 1];

    if (valid.size === 0) {
      content = join(content, after);
      continue;
    }

    for (const number of valid) cited.add(number);
    content += [...valid].map((number) => `[${number}]`).join("") + after;
  }

  return { content: content.trim(), cited };
}

/**
 * The result of a complete text of the model. Citation n is `chunks[n - 1]`, as
 * in the prompt, and the numbers are not changed.
 */
export function checkAnswer(
  text: string,
  chunks: RetrievedChunk[],
): CheckedAnswer {
  if (isNoAnswer(text)) return notFoundAnswer;

  const { content, cited } = checkCitations(
    text.trimEnd().replace(cutOff, ""),
    chunks.length,
  );
  if (cited.size === 0) return notFoundAnswer;

  const sources = [...cited]
    .sort((a, b) => a - b)
    .map((citationNumber) => {
      const chunk = chunks[citationNumber - 1];

      return {
        citationNumber,
        chunkId: chunk.chunkId,
        documentName: chunk.documentName,
        page: chunk.page,
        excerpt: chunk.content,
        score: chunk.similarity,
      };
    });

  return { outcome: "answered", content, sources };
}
