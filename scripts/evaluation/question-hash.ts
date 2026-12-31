// Says which questions a run asked, when the file has changed since.

import { createHash } from "node:crypto";

import type { Question } from "./question-schema";

/**
 * Of the parsed questions, not of the file, so that line endings and layout do
 * not change it.
 */
export function hashOfQuestions(questions: Question[]): string {
  return createHash("sha256").update(JSON.stringify(questions)).digest("hex");
}
