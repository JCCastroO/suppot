// Asks a question set through the chat feature, one question after the other
// (spec 11, requirement 4, and ADR 0026). It has no search, prompt or check of
// its own, adds no retry and no time limit, and prints nothing.

import { randomUUID } from "node:crypto";

import {
  openAnswer,
  writeAnswer,
  type AnswerResult,
} from "@/features/chat";
import { configuredCostInMicros } from "@/features/usage";
import { logger } from "@/shared/lib/logger";

import type { Question } from "./question-schema";
import type { RunQuestion } from "./run-schema";

type Result<Outcome> = Extract<AnswerResult, { outcome: Outcome }>;

/** One question that was sent, as the run data holds it. */
type Turn = (
  | ((Result<"answered"> | Result<"not_found">) & { costMicros: number })
  | (Result<"error"> & { reservedCostMicros: number })
) & { durationMs: number };

/** `refused`: the monthly cap was reached, and nothing was sent. */
type Sent = { turn: Turn; conversationId?: string } | "refused";

async function send(
  id: string,
  question: string,
  visitorId: string,
  conversationId?: string,
): Promise<Sent> {
  const startedAt = performance.now();
  const durationMs = () => Math.round(performance.now() - startedAt);

  let opened;
  try {
    opened = await openAnswer({
      asker: { kind: "evaluation", visitorId },
      question,
      conversationId,
    });
    // The other refusals are for visitors, or for another's conversation.
    if (!opened.ok && opened.error.code !== "DEMO_PAUSED") throw opened.error;
  } catch (error) {
    logger.error({ questionId: id, err: error }, "A question failed");
    // `openAnswer` calls no paid API, so this cost nothing. A reservation it
    // made before it failed still counts against the cap.
    return {
      turn: {
        outcome: "error",
        errorCode: "INTERNAL_ERROR",
        reservedCostMicros: 0,
        durationMs: durationMs(),
      },
    };
  }
  if (!opened.ok) return "refused";

  // It never rejects. The script reads the result, not the events.
  const result = await writeAnswer(opened.value, () => {});
  if (result.outcome === "error") {
    const reservedCostMicros = opened.value.reservation.costMicros;
    return {
      turn: { ...result, reservedCostMicros, durationMs: durationMs() },
    };
  }

  const costMicros = configuredCostInMicros(result.usage);
  return {
    turn: { ...result, costMicros, durationMs: durationMs() },
    conversationId: opened.value.conversationId,
  };
}

const notAsked = { outcome: "not_asked" } as const;

type Asked = Pick<RunQuestion, "previousTurn" | "result">;

/** The previous question, if any, and then the question itself. */
async function askQuestion({
  id,
  question,
  previousQuestion,
}: Question): Promise<Asked> {
  const visitorId = randomUUID();
  let conversationId: string | undefined;
  let previousTurn: Turn | undefined;

  if (previousQuestion !== undefined) {
    const sent = await send(id, previousQuestion, visitorId);
    if (sent === "refused") return { result: notAsked };

    previousTurn = sent.turn;
    conversationId = sent.conversationId;
    // Without its earlier turn it would be another question.
    if (previousTurn.outcome === "error") {
      const { errorCode } = previousTurn;
      return {
        previousTurn,
        result: { outcome: "error", errorCode },
      };
    }
  }

  const sent = await send(id, question, visitorId, conversationId);
  return { previousTurn, result: sent === "refused" ? notAsked : sent.turn };
}

/**
 * The questions of the run data, in the order of the set, without a review.
 * After a refusal by the monthly cap, the rest are `not_asked`. `onAsked` is
 * called for each question, as soon as it has its result.
 */
export async function askQuestions(
  questions: Question[],
  onAsked: (asked: RunQuestion) => void = () => {},
): Promise<RunQuestion[]> {
  const entries: RunQuestion[] = [];
  let stopped = false;

  for (const question of questions) {
    const asked: Asked = stopped
      ? { result: notAsked }
      : await askQuestion(question);
    stopped ||= asked.result.outcome === "not_asked";

    const entry = entryOf(question, asked);
    entries.push(entry);
    onAsked(entry);
  }

  return entries;
}

function entryOf(question: Question, asked: Asked): RunQuestion {
  const { id, previousQuestion, expectedSources, mustInclude } = question;
  const entry = {
    id,
    question: question.question,
    previousQuestion,
    expectedSources,
    mustInclude,
    ...asked,
  };

  return question.answerable
    ? { ...entry, answerable: true, review: { verdict: null } }
    : {
        ...entry,
        answerable: false,
        review: { verdict: null, inventsPolicy: null },
      };
}
