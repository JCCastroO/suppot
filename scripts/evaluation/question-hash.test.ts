import { describe, expect, it } from "vitest";

import { hashOfQuestions } from "./question-hash";
import { questionSetSchema } from "./question-schema";
import mainFile from "./questions.json";

const hashOfFile = (text: string) =>
  hashOfQuestions(questionSetSchema.parse(JSON.parse(text)));

describe("the hash of a question set", () => {
  const lines = JSON.stringify(mainFile, null, 2);

  it("does not change with the line endings of the file", () => {
    const windows = lines.replaceAll("\n", "\r\n");

    expect(windows).not.toBe(lines);
    expect(hashOfFile(windows)).toBe(hashOfFile(lines));
    expect(hashOfFile(lines)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes with a question", () => {
    const [first, ...rest] = mainFile;
    const changed = [{ ...first, question: `${first.question}?` }, ...rest];

    expect(hashOfFile(JSON.stringify(changed))).not.toBe(hashOfFile(lines));
  });
});
