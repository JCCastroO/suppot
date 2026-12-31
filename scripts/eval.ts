// Asks the evaluation questions through the production code and prints a
// summary, and saves the report of the run in docs/eval/ (spec 11, ADR 0026).
// Every run pays for its calls, unless AI_PROVIDER is "fake". Run it with
// `npm run eval`, on a local database that holds the demo documents. The steps
// and the options are in docs/eval/README.md.

// First, so that @/features/chat can be loaded.
import "./evaluation/react-component";

import { join, relative } from "node:path";

import { answerPromptVersion } from "@/features/chat";
import {
  listDocuments,
  maxChunkTokens,
  type DocumentSummary,
} from "@/features/knowledge";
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
import { gitState } from "./evaluation/git-state";
import heldOutFile from "./evaluation/held-out-questions.json";
import { isLocalDatabaseUrl } from "./evaluation/local-database";
import { readOptions, usage } from "./evaluation/options";
import { hashOfQuestions } from "./evaluation/question-hash";
import { questionSetSchema, type Question } from "./evaluation/question-schema";
import questionsFile from "./evaluation/questions.json";
import { renderSavedReport, saveReport } from "./evaluation/report-files";
import { runSchema, type Run } from "./evaluation/run-schema";
import { questionLine, succeeded, summaryLines } from "./evaluation/summary";
import { runCommand } from "./run-command";

const questionFiles = {
  main: { name: "questions.json", content: questionsFile },
  heldOut: { name: "held-out-questions.json", content: heldOutFile },
};

// Each field is named. A group of settings is never copied whole: that of the
// AI provider holds the API key.
function configurationOf(
  questionSet: string,
  questions: Question[],
  documents: DocumentSummary[],
): Run["configuration"] {
  const ai = getAiConfig();
  const retrieval = getRetrievalConfig();

  return {
    questionSet,
    questionSetHash: hashOfQuestions(questions),
    // The repository of this script, wherever it is run from.
    ...gitState(join(__dirname, "..")),
    aiProvider: ai.AI_PROVIDER,
    answerModel: ai.OPENAI_ANSWER_MODEL,
    reasoningEffort: ai.OPENAI_REASONING_EFFORT,
    embeddingModel: ai.OPENAI_EMBEDDING_MODEL,
    promptVersion: answerPromptVersion,
    topK: retrieval.RETRIEVAL_TOP_K,
    minSimilarity: retrieval.RETRIEVAL_MIN_SIMILARITY,
    maxChunkTokens,
    documents: documents
      .map(({ name, pageCount, createdAt }) => ({
        name,
        pageCount,
        importedAt: createdAt.toISOString(),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** The data of one run, or nothing if it was not started. */
async function evaluate(heldOut: boolean): Promise<Run | undefined> {
  // Before anything connects. The URL holds a password, so it is not printed.
  if (!isLocalDatabaseUrl(getDatabaseConfig().DATABASE_URL)) {
    console.error(
      "Not started: the host of DATABASE_URL must be localhost, 127.0.0.1 or ::1, with no host parameter.",
    );
    return undefined;
  }

  const { name, content } = questionFiles[heldOut ? "heldOut" : "main"];
  const questions = questionSetSchema.parse(content);

  const documents = await listDocuments();
  if (!holdsDemoDocuments(documents)) {
    console.error(
      `Not started: the database must hold these documents and no other, each once and ready: ${demoDocumentNames.join(", ")}.`,
    );
    return undefined;
  }

  // Also checks the settings, before the first paid call.
  const configuration = configurationOf(name, questions, documents);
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

/** Needs no database, key or setting. */
function render(file: string): boolean {
  const rendered = renderSavedReport(file);
  if (!rendered.ok) {
    console.error(`Not rendered: ${file}: ${rendered.error.message}`);
    return false;
  }

  console.log(`Rendered: ${rendered.value}`);
  return true;
}

runCommand(async () => {
  const command = readOptions(process.argv.slice(2), process.env);
  if (!command) {
    console.error(usage);
    return false;
  }
  if (command.kind === "render") return render(command.file);

  const run = await evaluate(command.heldOut);
  if (!run) return false;

  // Also a run that stopped early: its report says that it is incomplete.
  // Printed first: it is all that is left of a paid run if the save fails.
  console.log(summaryLines(run).join("\n"));
  const folder = join(process.cwd(), "docs", "eval");
  const saved = saveReport(folder, run, command.label);
  for (const file of [saved.json, saved.markdown]) {
    console.log(`Saved: ${relative(process.cwd(), file)}`);
  }
  return succeeded(run);
});
