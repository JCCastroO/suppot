import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// What a browser gets must not bring server code with it (ADR 0025).
const allowed = [
  "react",
  "zod",
  "@/shared/lib/result",
  "../chat-events",
  "../question-limits",
  "./ask-question",
  "./chat-state",
  "./chat-texts",
  "./read-events",
  "./turnstile-script",
  "./use-chat",
];

const importsOf = (file: string) => {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  return [...source.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)].map(
    (match) => match[1],
  );
};

describe("a file that the browser imports", () => {
  it.each([
    "./chat-events.ts",
    "./question-limits.ts",
    "./ui/ask-question.ts",
    "./ui/chat-state.ts",
    "./ui/chat-texts.ts",
    "./ui/read-events.ts",
    "./ui/turnstile-script.ts",
    "./ui/use-chat.ts",
    "./ui/use-turnstile.ts",
    "../../shared/lib/result.ts",
  ])("imports no server code: %s", (file) => {
    for (const name of importsOf(file)) expect(allowed).toContain(name);
  });
});
