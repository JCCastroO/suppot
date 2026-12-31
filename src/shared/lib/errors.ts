import { randomUUID } from "node:crypto";

import { logger } from "./logger";
import { getRequestId } from "./request-context";

// A feature that needs a new error code adds it here, with its status.
const statusByCode = {
  INVALID_INPUT: 400,
  BOT_CHECK_FAILED: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  PROCESSING_BUSY: 409,
  DOCUMENT_DELETED: 409,
  DOCUMENT_TOO_LARGE: 413,
  NOT_A_PDF: 415,
  TOO_MANY_PAGES: 422,
  PDF_ENCRYPTED: 422,
  NO_TEXT_FOUND: 422,
  VISITOR_LIMIT: 429,
  INTERNAL_ERROR: 500,
  EMBEDDING_FAILED: 502,
  SERVICE_UNAVAILABLE: 503,
  DEMO_PAUSED: 503,
  PROCESSING_TIMEOUT: 504,
} as const;

export type ErrorCode = keyof typeof statusByCode;

/** The response for an expected failure. `message` is shown to the user. */
export function errorResponse(error: {
  code: ErrorCode;
  message: string;
}): Response {
  let { code, message } = error;

  if (!Object.hasOwn(statusByCode, code)) {
    logger.error({ code }, "Unknown error code");
    code = "INTERNAL_ERROR";
  }
  if (code === "INTERNAL_ERROR") {
    message = "Something went wrong. Try again.";
  }

  const requestId = getRequestId() ?? randomUUID();

  return Response.json(
    { error: { code, message, requestId } },
    { status: statusByCode[code] },
  );
}
