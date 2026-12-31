// Asks the evaluation questions through the production code and prints a
// summary (spec 11, ADR 0026). Every run pays for its calls, unless
// AI_PROVIDER is "fake". Run it with `npm run eval`, on a local database that
// holds the demo documents.

// First, so that @/features/chat can be loaded.
import "./evaluation/react-component";

import { answerPromptVersion } from "@/features/chat";
import { listDocuments, maxChunkTokens } from "@/features/knowledge";
import {
  getAiConfig,
  getDatabaseConfig,
  getRetrievalConfig,
} from "@/shared/config";

import { askQuestions } from "./evaluation/ask-questions";
import {
  demoDocumentNames,
  holdsDemoDocuments,
} from "./evaluation/demo-documents";
import { isLocalDatabaseUrl } from "./evaluation/local-database";
import { questionSetSchema } from "./evaluation/question-schema";
import questionsFile from "./evaluation/questions.json";
import { runSchema, type Run } from "./evaluation/run-schema";
import { questionLine, succeeded, summaryLines } from "./evaluation/summary";
import { runCommand } from "./run-command";

function configurationOf(questionSet: string): Run["configuration"] {
  const ai = getAiConfig();
  const retrieval = getRetrievalConfig();

  return {
    questionSet,
    aiProvider: ai.AI_PROVIDER,
    answerModel: ai.OPENAI_ANSWER_MODEL,
    reasoningEffort: ai.OPENAI_REASONING_EFFORT,
    embeddingModel: ai.OPENAI_EMBEDDING_MODEL,
    promptVersion: answerPromptVersion,
    topK: retrieval.RETRIEVAL_TOP_K,
    minSimilarity: retrieval.RETRIEVAL_MIN_SIMILARITY,
    maxChunkTokens,
  };
}

/** The data of one run, or nothing if it was not started. */
async function evaluate(): Promise<Run | undefined> {
  // Before anything connects. The URL holds a password, so it is not printed.
  if (!isLocalDatabaseUrl(getDatabaseConfig().DATABASE_URL)) {
    console.error(
      "Not started: the host of DATABASE_URL must be localhost, 127.0.0.1 or ::1, with no host parameter.",
    );
    return undefined;
  }

  // Also checks the settings, before the first paid call.
  const configuration = configurationOf("questions.json");
  const questions = questionSetSchema.parse(questionsFile);

  if (!holdsDemoDocuments(await listDocuments())) {
    console.error(
      `Not started: the database must hold these documents and no other, each once and ready: ${demoDocumentNames.join(", ")}.`,
    );
    return undefined;
  }

  const startedAt = new Date().toISOString();
  const start = performance.now();
  const asked = await askQuestions(questions, (question) =>
    console.log(questionLine(question)),
  );

  // Drops what the features return and the run data does not hold.
  return runSchema.parse({
    startedAt,
    durationMs: Math.round(performance.now() - start),
    configuration,
    questions: asked,
  });
}

runCommand(async () => {
  const run = await evaluate();
  if (!run) return false;

  console.log(summaryLines(run).join("\n"));
  return succeeded(run);
});
