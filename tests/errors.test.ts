import { describe, expect, it, vi } from "vitest";

import { type ErrorCode, errorResponse } from "@/shared/lib/errors";
import { logger } from "@/shared/lib/logger";
import { runWithRequestId } from "@/shared/lib/request-context";

const respond = (code: ErrorCode, message: string) =>
  runWithRequestId("request-1", () => errorResponse({ code, message }));

const internalBody = {
  error: {
    code: "INTERNAL_ERROR",
    message: "Something went wrong. Try again.",
    requestId: "request-1",
  },
};

describe("error mapping", () => {
  it.each<[ErrorCode, number]>([
    ["INVALID_INPUT", 400],
    ["UNAUTHORIZED", 401],
    ["FORBIDDEN", 403],
    ["NOT_FOUND", 404],
    ["PROCESSING_BUSY", 409],
    ["DOCUMENT_DELETED", 409],
    ["DOCUMENT_TOO_LARGE", 413],
    ["NOT_A_PDF", 415],
    ["TOO_MANY_PAGES", 422],
    ["PDF_ENCRYPTED", 422],
    ["NO_TEXT_FOUND", 422],
    ["VISITOR_LIMIT", 429],
    ["EMBEDDING_FAILED", 502],
    ["SERVICE_UNAVAILABLE", 503],
    ["DEMO_PAUSED", 503],
    ["PROCESSING_TIMEOUT", 504],
  ])("maps %s to %i", async (code, status) => {
    const response = respond(code, "Explained.");

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({
      error: { code, message: "Explained.", requestId: "request-1" },
    });
  });

  it("replaces the message of an internal error", async () => {
    const response = respond("INTERNAL_ERROR", "table users is missing");

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(internalBody);
  });

  it.each(["SOMETHING_ELSE", "toString"])(
    "turns the unknown code %s into a generic 500",
    async (code) => {
      const log = vi.spyOn(logger, "error").mockImplementation(() => {});

      const response = respond(code as ErrorCode, "internal detail");

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(internalBody);
      expect(log).toHaveBeenCalledOnce();
    },
  );
});
