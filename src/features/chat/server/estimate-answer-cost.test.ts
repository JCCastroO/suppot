import { describe, expect, it } from "vitest";

import { maxChunkTokens, type RetrievedChunk } from "@/features/knowledge";

import { maxQuestionLength } from "../question-limits";
import {
  buildAnswerPrompt,
  historyLimit,
  maxOutputTokens,
} from "./answer-prompt";
import { estimateAnswerCost } from "./estimate-answer-cost";

const topK = 5;
// The longest question, of the character that grows in the prompt: each "<"
// becomes a character of 3 bytes.
const longest = "<".repeat(maxQuestionLength);

const bytesOf = (text: string) => Buffer.byteLength(text);

// The parts of the table of ADR 0023, with the values of its constants.
const excerpts = (topK + 1) * 1_000;
const history = 3 * (1_500 + 800);

/** Instructions, question and tags: the prompt without excerpts and history. */
function promptBytes(question: string) {
  const { instructions, messages } = buildAnswerPrompt({
    question,
    chunks: [],
    history: [],
  });
  return bytesOf(instructions) + bytesOf(messages[0].content);
}

describe("the estimate of an answer", () => {
  it("is built from the limits of the answer", () => {
    expect({
      maxChunkTokens,
      maxOutputTokens,
      maxQuestionLength,
      historyLimit,
    }).toEqual({
      maxChunkTokens: 500,
      maxOutputTokens: 400,
      maxQuestionLength: 500,
      historyLimit: 3,
    });
  });

  it("follows the table for a first question", () => {
    // The tags around the question and its 500 replaced characters.
    expect(promptBytes(longest)).toBeGreaterThan(1_500);

    expect(
      estimateAnswerCost({ question: longest, isFollowUp: false, topK }),
    ).toEqual({
      embeddingTokens: 500,
      inputTokens: promptBytes(longest) + 200 + excerpts,
      outputTokens: 400,
    });
  });

  it("follows the table for a follow-up", () => {
    expect(
      estimateAnswerCost({ question: longest, isFollowUp: true, topK }),
    ).toEqual({
      embeddingTokens: 500 + 1_501,
      inputTokens: promptBytes(longest) + 200 + excerpts + history,
      outputTokens: 400,
    });
  });

  it("counts the question in bytes, not in characters", () => {
    const question = "€".repeat(maxQuestionLength);

    expect(
      estimateAnswerCost({ question, isFollowUp: false, topK })
        .embeddingTokens,
    ).toBe(1_500);
  });

  it("reserves one excerpt more than RETRIEVAL_TOP_K", () => {
    const inputOf = (k: number) =>
      estimateAnswerCost({ question: "Why?", isFollowUp: false, topK: k })
        .inputTokens!;

    expect(inputOf(1)).toBe(promptBytes("Why?") + 200 + 2 * 1_000);
    expect(inputOf(20) - inputOf(1)).toBe(19 * 1_000);
  });

  it.each([
    ["a first question", false, 0],
    ["a follow-up", true, historyLimit],
  ])(
    "covers the bytes of the largest prompt of %s, without excerpts and answers",
    (_, isFollowUp, exchanges) => {
      const chunk: RetrievedChunk = {
        chunkId: "chunk",
        documentName: "manual.pdf",
        page: 1,
        content: "secret excerpt",
        similarity: 1,
      };
      const { instructions, messages } = buildAnswerPrompt({
        question: longest,
        chunks: Array.from({ length: topK + 1 }, () => chunk),
        history: Array.from({ length: exchanges }, () => ({
          question: longest,
          answer: "secret answer",
        })),
      });
      const ownText = [
        instructions,
        ...messages
          .filter(({ role }) => role === "user")
          .map(({ content }) =>
            content.replace(/<excerpt [^>]*>[\s\S]*?<\/excerpt>\n\n/g, ""),
          ),
      ].join("");
      expect(ownText).not.toContain("secret");
      expect(messages).toHaveLength(2 * exchanges + 1);

      const estimate = estimateAnswerCost({
        question: longest,
        isFollowUp,
        topK,
      });
      const reservedForIt =
        estimate.inputTokens! - excerpts - exchanges * 800;

      expect(bytesOf(ownText)).toBeLessThanOrEqual(reservedForIt);
    },
  );
});
