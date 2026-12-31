// Reads the body of `POST /api/messages`. The question is a customer's text:
// never log it or put it in a message.

import { z } from "zod";

import { err, ok, type Result } from "@/shared/lib/result";

const maxBodyBytes = 8 * 1024;

/** In the length of the string, which counts UTF-16 code units. */
export const maxQuestionLength = 500;

const bodySchema = z.object({
  conversationId: z.uuid().optional(),
  question: z
    .string()
    .trim()
    .min(1)
    // Not .max(), which counts code points and not the length of the string.
    .refine((question) => question.length <= maxQuestionLength)
    // PostgreSQL cannot store it.
    .refine((question) => !question.includes("\0")),
  // Its length is for the bot check, which has its own message (ADR 0024).
  turnstileToken: z.string().optional(),
});

export type QuestionRequest = z.infer<typeof bodySchema>;

const invalid = () =>
  err(
    "INVALID_INPUT",
    `Send a question of 1 to ${maxQuestionLength} characters.`,
  );

const isJson = (contentType: string | null) =>
  contentType?.split(";")[0].trim().toLowerCase() === "application/json";

// The server reads no more than the length says, so checking it limits the body.
const isSmall = (contentLength: string | null) =>
  /^\d+$/.test(contentLength ?? "") && Number(contentLength) <= maxBodyBytes;

/**
 * The question, trimmed, the id of its conversation if it continues one, and
 * the token of the bot check if one was sent. The id is only checked for its
 * form, not for its owner, and the token only to be text.
 */
export async function readQuestion(
  request: Request,
): Promise<Result<QuestionRequest, "INVALID_INPUT">> {
  // Refused from the headers alone, with the body untouched.
  if (
    !isJson(request.headers.get("content-type")) ||
    !isSmall(request.headers.get("content-length"))
  ) {
    return invalid();
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    // Not JSON, or the body broke off.
    return invalid();
  }

  const body = bodySchema.safeParse(json);
  return body.success ? ok(body.data) : invalid();
}
