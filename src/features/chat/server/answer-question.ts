// The answer to one question, from the documents (spec 08), in the two steps of
// ADR 0020. It knows nothing about HTTP. The question, the excerpts and the
// answer are text of customers and documents: only the logger may print an
// error, and nothing else of them is logged.

import { randomUUID } from "node:crypto";

import { searchChunks, type RetrievedChunk } from "@/features/knowledge";
import {
  reserveCost,
  reserveQuestion,
  settleUsage,
  verifyVisitor,
  type LimitErrorCode,
  type Reservation,
} from "@/features/usage";
import { getAiProvider, type AiErrorCode, type TokenUsage } from "@/shared/ai";
import { getRetrievalConfig } from "@/shared/config";
import { logger } from "@/shared/lib/logger";
import { err, ok, type Result } from "@/shared/lib/result";

import {
  buildAnswerPrompt,
  historyLimit,
  maxOutputTokens,
  type Exchange,
} from "./answer-prompt";
import {
  checkAnswer,
  notFoundAnswer,
  type CheckedAnswer,
  type Source,
} from "./check-answer";
import {
  addQuestion,
  findExchanges,
  saveReply,
  startConversation,
  ownsConversation,
} from "./conversations";
import { estimateAnswerCost } from "./estimate-answer-cost";
import { createHoldBack } from "./no-answer";
import { passesRetrievalGate } from "./retrieval-gate";

// Not the codes of `errorResponse`: these are never turned into an HTTP status.
const streamErrors = {
  ANSWER_FAILED: {
    message: "We couldn't answer right now. Try again.",
    retryable: true,
  },
  ANSWER_TIMEOUT: {
    message: "The answer took too long. Try again.",
    retryable: true,
  },
  SERVICE_UNAVAILABLE: {
    message: "The assistant is not available right now.",
    retryable: false,
  },
  INTERNAL_ERROR: {
    message: "Something went wrong. Try again.",
    retryable: true,
  },
} as const;

export type StreamErrorCode = keyof typeof streamErrors;

const streamCodeOf: Record<AiErrorCode, StreamErrorCode> = {
  RATE_LIMITED: "ANSWER_FAILED",
  UNAVAILABLE: "ANSWER_FAILED",
  TIMEOUT: "ANSWER_TIMEOUT",
  QUOTA_EXHAUSTED: "SERVICE_UNAVAILABLE",
  INVALID_REQUEST: "SERVICE_UNAVAILABLE",
};

export type ChatSource = Pick<
  Source,
  "citationNumber" | "documentName" | "page" | "excerpt"
>;

/** Any number of `delta`, then one `done` or one `error`. */
export type ChatEvent =
  | { type: "delta"; text: string }
  | {
      type: "done";
      outcome: CheckedAnswer["outcome"];
      content: string;
      sources: ChatSource[];
    }
  | {
      type: "error";
      code: StreamErrorCode;
      message: string;
      retryable: boolean;
    };

export type OpenedAnswer = {
  conversationId: string;
  questionId: string;
  /** Of the reply that `writeAnswer` will save. */
  replyId: string;
  question: string;
  /** The worst-case cost, which already counts against the cap. */
  reservation: Reservation;
};

/**
 * Who asks: a visitor, with the bot check, the daily limits and the monthly
 * cap, or the evaluation, with the cap only. `visitorId` is the owner of the
 * conversation. `ip` is the plain address from `clientIp`, and
 * `turnstileToken` the one of the widget, for a new conversation.
 */
export type Asker =
  | {
      kind: "visitor";
      visitorId: string;
      ip: string;
      turnstileToken?: string;
    }
  | { kind: "evaluation"; visitorId: string };

type Send = (event: ChatEvent) => void;

/** What is logged about an answer, filled in as it goes. Never any text. */
type Stats = {
  chunkCount?: number;
  embeddingTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  searchMs?: number;
  modelMs?: number;
  /** The provider's code, or `INTERNAL_ERROR`. */
  errorCode?: AiErrorCode | "INTERNAL_ERROR";
  /** Why an answer without a provider failure ended in `error` (ADR 0002). */
  reason?: "client_disconnected";
};

/** An answer, or the code of the `error` event. */
type Ending = CheckedAnswer | { outcome: "error"; code: StreamErrorCode };

const since = (start: number) => Math.round(performance.now() - start);

const errorEvent = (code: StreamErrorCode): ChatEvent => ({
  type: "error",
  code,
  ...streamErrors[code],
});

function failed(providerCode: AiErrorCode, stats: Stats): Ending {
  stats.errorCode = providerCode;
  return { outcome: "error", code: streamCodeOf[providerCode] };
}

/**
 * The visitor left, so the answer was cancelled. The code of the cancelled call
 * says nothing (ADR 0013), and nobody is left to read the event.
 */
function disconnected(stats: Stats): Ending {
  stats.reason = "client_disconnected";
  return { outcome: "error", code: "ANSWER_FAILED" };
}

/** Reserves the worst-case cost of one answer (ADR 0023). */
function reserveAnswer(
  asker: Asker,
  question: string,
  isFollowUp: boolean,
): Promise<Result<Reservation, LimitErrorCode>> {
  const estimate = estimateAnswerCost({
    question,
    isFollowUp,
    topK: getRetrievalConfig().RETRIEVAL_TOP_K,
  });
  if (asker.kind === "evaluation") return reserveCost(estimate);

  const { visitorId, ip } = asker;
  return reserveQuestion({ visitorId, ip }, estimate);
}

/**
 * Does everything that can still fail before the events start: it checks that
 * the conversation is the asker's, makes the bot check, reserves the cost and
 * saves the question, in this order (ADR 0002). A conversation of another
 * visitor is not found, and then nothing is checked, reserved or written. Only
 * a visitor's new conversation is checked (ADR 0024). A refusal by the check or
 * by a limit writes nothing. A database failure is thrown.
 */
export async function openAnswer({
  asker,
  question,
  conversationId,
}: {
  asker: Asker;
  question: string;
  /** Unset for a new conversation. */
  conversationId?: string;
}): Promise<
  Result<OpenedAnswer, "NOT_FOUND" | "BOT_CHECK_FAILED" | LimitErrorCode>
> {
  const { visitorId } = asker;
  if (
    conversationId !== undefined &&
    !(await ownsConversation(conversationId, visitorId))
  ) {
    return err("NOT_FOUND", "The conversation was not found.");
  }

  // A follow-up needs no check, and a token that it sends is ignored.
  if (conversationId === undefined && asker.kind === "visitor") {
    const verified = await verifyVisitor(asker.turnstileToken);
    if (!verified.ok) return verified;
  }

  const reserved = await reserveAnswer(
    asker,
    question,
    conversationId !== undefined,
  );
  if (!reserved.ok) return reserved;

  const saved =
    conversationId === undefined
      ? await startConversation(visitorId, question)
      : {
          conversationId,
          questionId: await addQuestion(conversationId, question),
        };

  return ok({
    ...saved,
    replyId: randomUUID(),
    question,
    reservation: reserved.value,
  });
}

/** Sends the deltas of the model and returns its whole text. */
async function streamText(
  question: string,
  chunks: RetrievedChunk[],
  history: Exchange[],
  send: Send,
  signal?: AbortSignal,
): Promise<Result<{ text: string; usage: TokenUsage }, AiErrorCode>> {
  const events = getAiProvider().streamAnswer(
    { ...buildAnswerPrompt({ question, chunks, history }), maxOutputTokens },
    signal,
  );
  const holdBack = createHoldBack();
  let text = "";

  for await (const event of events) {
    if (event.type === "completed") return ok({ text, usage: event.usage });
    if (event.type === "failed") {
      return err(event.code, "The model call failed.");
    }

    text += event.text;
    const shown = holdBack(event.text);
    if (shown) send({ type: "delta", text: shown });
  }

  throw new Error("The answer stream ended without a final event.");
}

/** Searches, asks the model and checks its text. Saves nothing. */
async function createAnswer(
  { questionId, question }: OpenedAnswer,
  send: Send,
  stats: Stats,
  signal?: AbortSignal,
): Promise<Ending> {
  const history = await findExchanges(questionId, historyLimit);
  // A follow-up may not say what it is about, so the previous question is
  // searched with it (spec 08, requirement 10).
  const previous = history.at(-1);
  const searchText = previous ? `${previous.question}\n${question}` : question;

  let start = performance.now();
  const searched = await searchChunks(searchText, signal);
  stats.searchMs = since(start);
  if (signal?.aborted) return disconnected(stats);
  if (!searched.ok) return failed(searched.error.code, stats);

  const { chunks, usage } = searched.value;
  stats.chunkCount = chunks.length;
  stats.embeddingTokens = usage.inputTokens;

  const { RETRIEVAL_MIN_SIMILARITY } = getRetrievalConfig();
  if (!passesRetrievalGate(chunks, RETRIEVAL_MIN_SIMILARITY)) {
    return notFoundAnswer;
  }

  start = performance.now();
  const answered = await streamText(question, chunks, history, send, signal);
  stats.modelMs = since(start);
  if (!answered.ok) {
    // Not checked after `completed`: that answer is paid for, so it is saved.
    if (signal?.aborted) return disconnected(stats);
    return failed(answered.error.code, stats);
  }

  stats.inputTokens = answered.value.usage.inputTokens;
  stats.outputTokens = answered.value.usage.outputTokens;

  return checkAnswer(answered.value.text, chunks);
}

/** The reader may be gone: that must not stop the answer. Logged once. */
function guarded(send: Send, replyId: string): Send {
  let reported = false;

  return (event) => {
    try {
      send(event);
    } catch (error) {
      if (reported) return;
      reported = true;
      logger.warn({ replyId, err: error }, "Sending an event failed");
    }
  };
}

const toDone = ({ outcome, content, sources }: CheckedAnswer): ChatEvent => ({
  type: "done",
  outcome,
  content,
  sources: sources.map(({ citationNumber, documentName, page, excerpt }) => ({
    citationNumber,
    documentName,
    page,
    excerpt,
  })),
});

/**
 * Answers an opened question and calls `send` for each event. It runs to its
 * end whether or not anyone reads them, and it never rejects. `done` and the
 * `error` of a failed answer are sent after the reply is saved. When the save
 * fails, the question stays without a reply.
 *
 * An answer that does not end in `error` replaces its reserved cost with the
 * real one (ADR 0002). Any other answer keeps the whole reservation.
 *
 * The signal says that the visitor left. It cancels the calls of the provider
 * and ends the answer in `error`, unless the model has already completed. It
 * never cancels the settlement or the save.
 */
export async function writeAnswer(
  opened: OpenedAnswer,
  send: Send,
  signal?: AbortSignal,
): Promise<void> {
  const { conversationId, questionId, replyId } = opened;
  const startedAt = performance.now();
  const emit = guarded(send, replyId);
  const stats: Stats = {};

  let ending: Ending;
  try {
    ending = await createAnswer(opened, emit, stats, signal);
  } catch (error) {
    logger.error({ replyId, err: error }, "Answering failed");
    stats.errorCode = "INTERNAL_ERROR";
    ending = { outcome: "error", code: "INTERNAL_ERROR" };
  }

  const fields = () => ({
    conversationId,
    replyId,
    outcome: ending.outcome,
    ...stats,
    durationMs: since(startedAt),
  });

  // The one place that settles (ADR 0022). After a failure the real usage is
  // unknown. Before the save, so that a failed save cannot skip it.
  if (ending.outcome !== "error") {
    await settleUsage(opened.reservation, {
      // Every such answer was searched. The model may not have been called.
      embeddingTokens: stats.embeddingTokens!,
      inputTokens: stats.inputTokens,
      outputTokens: stats.outputTokens,
    });
  }

  // The one place that saves. Every ending comes here.
  try {
    await saveReply({
      id: replyId,
      questionId,
      ...(ending.outcome === "error"
        ? { outcome: ending.outcome, content: "", sources: [] }
        : ending),
    });
  } catch (error) {
    logger.error({ ...fields(), err: error }, "The reply could not be saved");
    emit(errorEvent("INTERNAL_ERROR"));
    return;
  }

  logger.info(fields(), "Answer saved");
  emit(ending.outcome === "error" ? errorEvent(ending.code) : toDone(ending));
}
