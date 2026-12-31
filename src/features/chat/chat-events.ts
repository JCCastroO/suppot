// The events of `POST /api/messages` (spec 08). The server writes them and the
// browser checks them, so this file is safe for the browser.

import { z } from "zod";

const sourceSchema = z.object({
  citationNumber: z.number(),
  documentName: z.string(),
  page: z.number(),
  excerpt: z.string(),
});

const errorCodeSchema = z.enum([
  "ANSWER_FAILED",
  "ANSWER_TIMEOUT",
  "SERVICE_UNAVAILABLE",
  "INTERNAL_ERROR",
]);

/** The name of an event is its `type`; its data holds the other fields. */
export const streamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"),
    conversationId: z.uuid(),
    /** Of the reply. */
    messageId: z.uuid(),
  }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({
    type: z.literal("done"),
    outcome: z.enum(["answered", "not_found"]),
    content: z.string(),
    sources: z.array(sourceSchema),
  }),
  z.object({
    type: z.literal("error"),
    code: errorCodeSchema,
    message: z.string(),
    retryable: z.boolean(),
  }),
]);

/** One `start`, any number of `delta`, then one `done` or one `error`. */
export type StreamEvent = z.infer<typeof streamEventSchema>;

/** The events of the answer itself, after `start`. */
export type ChatEvent = Exclude<StreamEvent, { type: "start" }>;

export type ChatSource = z.infer<typeof sourceSchema>;

export type StreamErrorCode = z.infer<typeof errorCodeSchema>;
