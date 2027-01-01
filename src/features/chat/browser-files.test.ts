import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// What a browser gets must not bring server code with it (ADR 0025).
const allowed = [
  "react",
  "zod",
  "@/shared/lib/result",
  "../chat-events",
  "../citation-marker",
  "../conversation-retention",
  "../question-limits",
  "./announcement",
  "./announcer",
  "./answer-text",
  "./ask-question",
  "./button-styles",
  "./chat-state",
  "./chat-texts",
  "./exchange-answer",
  "./follow-new-text",
  "./icon",
  "./read-events",
  "./source-panel",
  "./turnstile-script",
  "./use-chat",
  "./use-turnstile",
];

const browserFiles = [
  "./chat-events.ts",
  "./citation-marker.ts",
  "./conversation-retention.ts",
  "./question-limits.ts",
  "./ui/announcement.ts",
  "./ui/announcer.tsx",
  "./ui/answer-text.tsx",
  "./ui/ask-question.ts",
  "./ui/button-styles.ts",
  "./ui/chat-panel.tsx",
  "./ui/chat-state.ts",
  "./ui/chat-texts.ts",
  "./ui/exchange-answer.tsx",
  "./ui/follow-new-text.tsx",
  "./ui/icon.tsx",
  "./ui/read-events.ts",
  "./ui/source-panel.tsx",
  "./ui/turnstile-script.ts",
  "./ui/use-chat.ts",
  "./ui/use-turnstile.ts",
  "../../shared/lib/result.ts",
];

const sourceOf = (file: string) =>
  readFileSync(new URL(file, import.meta.url), "utf8");

const importsOf = (file: string) =>
  [...sourceOf(file).matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)].map(
    (match) => match[1],
  );

describe("a file that the browser imports", () => {
  it.each(browserFiles)("imports no server code: %s", (file) => {
    for (const name of importsOf(file)) expect(allowed).toContain(name);
  });

  // Text of the model must never become HTML (spec 10, requirement 7).
  it.each(browserFiles)("never sets inner HTML: %s", (file) => {
    expect(sourceOf(file)).not.toContain("dangerouslySetInnerHTML");
  });
});
