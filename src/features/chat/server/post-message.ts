// The handler of `POST /api/messages` (spec 08, ADR 0020): HTTP errors first,
// then the answer as server-sent events.

import { after } from "next/server";

import { clientIp } from "@/shared/lib/client-ip";
import { errorResponse } from "@/shared/lib/errors";

import {
  openAnswer,
  writeAnswer,
  type ChatEvent,
  type OpenedAnswer,
} from "./answer-question";
import { readQuestion } from "./read-question";
import { issueVisitorId, readVisitorId } from "./visitor";

type MessageEvent =
  | { type: "start"; conversationId: string; messageId: string }
  | ChatEvent;

const eventHeaders = {
  "Content-Type": "text/event-stream",
  // `no-transform` also keeps Next.js from compressing, which would hold events.
  "Cache-Control": "no-store, no-transform",
};

const encoder = new TextEncoder();

// JSON escapes line breaks, so the data is always one line.
const encodeEvent = ({ type, ...data }: MessageEvent) =>
  encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);

const conversationNotFound = () =>
  errorResponse({
    code: "NOT_FOUND",
    message: "The conversation was not found.",
  });

/**
 * Starts the answer at once, whether or not the body is ever read, and lets
 * `after` wait for its end. A disconnect stops the answer (ADR 0020).
 */
function streamAnswer(
  opened: OpenedAnswer,
  requestSignal: AbortSignal,
): Response {
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const cancelled = new AbortController();
  // Both, as a visitor who leaves before the body is read only aborts the
  // request.
  const signal = AbortSignal.any([requestSignal, cancelled.signal]);

  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
    },
    cancel() {
      closed = true;
      cancelled.abort();
    },
  });

  // A cancelled stream throws on `enqueue` and `close`.
  const send = (event: MessageEvent) => {
    if (!closed) controller.enqueue(encodeEvent(event));
  };

  send({
    type: "start",
    conversationId: opened.conversationId,
    messageId: opened.replyId,
  });

  // Started here and not in `pull`, so that its log lines keep the request id.
  const ending = writeAnswer(opened, send, signal).then(() => {
    if (!closed) controller.close();
  });
  after(() => ending);

  return new Response(body, { headers: eventHeaders });
}

export async function postMessage(request: Request): Promise<Response> {
  const read = await readQuestion(request);
  if (!read.ok) return errorResponse(read.error);
  const { question, conversationId, turnstileToken } = read.value;

  let visitorId = await readVisitorId();
  if (visitorId === undefined) {
    // A new visitor has no conversation to continue, and gets no cookie here.
    if (conversationId !== undefined) return conversationNotFound();
    visitorId = await issueVisitorId();
  }

  // Always a visitor, whatever the request holds: only a script may skip the
  // bot check and the daily limits.
  const opened = await openAnswer({
    asker: {
      kind: "visitor",
      visitorId,
      ip: clientIp(request.headers),
      turnstileToken,
    },
    question,
    conversationId,
  });
  if (!opened.ok) return errorResponse(opened.error);

  return streamAnswer(opened.value, request.signal);
}
