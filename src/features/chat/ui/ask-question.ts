// One POST /api/messages, and what comes back (spec 08). `EventSource` cannot
// send a POST, so this uses `fetch`. It runs in the browser, so it imports no
// server code. The question and the answer are never logged.
import { z } from "zod";

import type { StreamEvent } from "../chat-events";
import { readEvents } from "./read-events";

export type MessageRequest = {
  question: string;
  /** Unset for a new conversation. */
  conversationId?: string;
  /** Of the bot check, for a new conversation. */
  turnstileToken?: string;
};

export type AnswerUpdate =
  | StreamEvent
  /** An error of the app before the stream, such as a limit. */
  | { type: "refused"; code: string; message: string }
  /** An error response that is not the app's. It can be retried. */
  | { type: "failed" }
  | { type: "connection-lost" }
  | { type: "aborted" };

const errorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

async function readRefusal(response: Response): Promise<AnswerUpdate> {
  try {
    const body = errorSchema.safeParse(await response.json());
    if (body.success) return { type: "refused", ...body.data.error };
  } catch {
    // Not JSON, such as the page of a 502, or the body broke off.
  }

  return { type: "failed" };
}

/**
 * Sends the question and yields what happens, in order. It never throws. The
 * last update is always one of `done`, `error`, `refused`, `failed`,
 * `connection-lost` or `aborted`. The signal aborts the request.
 */
export async function* askQuestion(
  request: MessageRequest,
  signal: AbortSignal,
): AsyncGenerator<AnswerUpdate, void, undefined> {
  try {
    const response = await fetch("/api/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Leaves out what is undefined.
      body: JSON.stringify(request),
      signal,
    });

    if (!response.ok) {
      const refusal = await readRefusal(response);
      yield signal.aborted ? { type: "aborted" } : refusal;
      return;
    }

    if (response.body) {
      for await (const event of readEvents(response.body)) {
        // It may have arrived before the abort.
        if (signal.aborted) break;

        yield event;
        if (event.type === "done" || event.type === "error") return;
      }
    }
  } catch {
    // The request or the stream failed, or an event cannot be read.
  }

  yield { type: signal.aborted ? "aborted" : "connection-lost" };
}
