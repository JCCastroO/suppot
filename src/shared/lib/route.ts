import "server-only";
import { randomUUID } from "node:crypto";
import { connection } from "next/server";

import { errorResponse } from "./errors";
import { logger } from "./logger";
import { runWithRequestId } from "./request-context";

// Imported when a handler fails: `npm run hash-password` loads this file through
// the index.ts of a feature, and next/navigation cannot be loaded outside
// Next.js with the react-server condition.
const navigation = () => import("next/navigation");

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
        const { unstable_rethrow } = await navigation();
        unstable_rethrow(error);
        logger.error({ err: error }, "Unhandled error");

        return errorResponse({ code: "INTERNAL_ERROR", message: "" });
      }
    });
  };
}
