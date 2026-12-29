import "server-only";
import { randomUUID } from "node:crypto";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";

import { errorResponse } from "./errors";
import { logger } from "./logger";
import { runWithRequestId } from "./request-context";

/** Wraps every route handler: request id, and a generic 500 for the unknown. */
export function route<Args extends unknown[]>(
  handler: (...args: Args) => Promise<Response>,
): (...args: Args) => Promise<Response> {
  return async (...args) => {
    // Keeps a GET handler from being run at build time (cacheComponents).
    await connection();

    return runWithRequestId(randomUUID(), async () => {
      try {
        return await handler(...args);
      } catch (error) {
        unstable_rethrow(error);
        logger.error({ err: error }, "Unhandled error");

        return errorResponse({ code: "INTERNAL_ERROR", message: "" });
      }
    });
  };
}
