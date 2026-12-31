// Run data for the tests of the metrics and the report.

import { runSchema, type Run } from "./run-schema";

export const usage = {
  embeddingTokens: 10,
  inputTokens: 100,
  outputTokens: 20,
};

export const page = (number: number, documentName = "refund-policy.pdf") => ({
  document: documentName,
  page: number,
});

export const chunk = (
  number: number,
  similarity = 0.8,
  documentName = "refund-policy.pdf",
) => ({
  documentName,
  page: number,
  similarity,
  content: `Text of page ${number}`,
});

export const source = (
  number: number,
  documentName = "refund-policy.pdf",
) => ({
  citationNumber: 1,
  documentName,
  page: number,
  excerpt: `Text of page ${number}`,
});

export const answered = (overrides: object = {}) => ({
  outcome: "answered",
  content: "You have 30 days [1].",
  sources: [source(1)],
  chunks: [chunk(1)],
  usage,
  costMicros: 50,
  durationMs: 1000,
  ...overrides,
});

export const notFound = (overrides: object = {}) => ({
  outcome: "not_found",
  reason: "no_answer",
  content: "I couldn't find this in the help documents.",
  chunks: [chunk(1)],
  usage,
  costMicros: 50,
  durationMs: 1000,
  ...overrides,
});

export const failed = (overrides: object = {}) => ({
  outcome: "error",
  errorCode: "TIMEOUT",
  reservedCostMicros: 900,
  durationMs: 5000,
  ...overrides,
});

export const notAsked = { outcome: "not_asked" };

export const answerable = (id: string, overrides: object = {}) => ({
  id,
  question: "How long do I have?",
  answerable: true,
  expectedSources: [page(1)],
  mustInclude: [],
  result: answered(),
  review: { verdict: null },
  ...overrides,
});

export const unanswerable = (id: string, overrides: object = {}) => ({
  id,
  question: "Do you sell gift cards?",
  answerable: false,
  expectedSources: [],
  mustInclude: [],
  result: notFound(),
  review: { verdict: null, inventsPolicy: null },
  ...overrides,
});

export const runData = (...questions: object[]) => ({
  startedAt: "2026-12-31T10:00:00.000Z",
  durationMs: 42_000,
  configuration: {
    questionSet: "questions.json",
    questionSetHash: "0".repeat(64),
    gitCommit: "a".repeat(40),
    uncommittedChanges: false,
    aiProvider: "openai",
    answerModel: "gpt-6-luna",
    reasoningEffort: "none",
    embeddingModel: "text-embedding-3-small",
    promptVersion: "answer-1",
    topK: 5,
    minSimilarity: 0.3,
    maxChunkTokens: 500,
    documents: [
      {
        name: "refund-policy.pdf",
        pageCount: 2,
        importedAt: "2026-12-30T09:00:00.000Z",
      },
    ],
  },
  questions,
});

export const run = (...questions: object[]): Run =>
  runSchema.parse(runData(...questions));
