// One DELETE /api/documents/{id}, and what its answer means (spec 07). It runs
// in the browser, so it imports no server code.
import { messageOfCode } from "../document-messages";
import { connectionError } from "./connection-error";
import { errorSchema } from "./send-upload";

const forbidden = "The delete was refused. Reload the page and try again.";

export type DeleteOutcome =
  | { type: "deleted" }
  | { type: "gone" }
  | { type: "signed-out" }
  | { type: "failed"; message: string };

function refusal(code: string): DeleteOutcome {
  if (code === "UNAUTHORIZED") return { type: "signed-out" };
  if (code === "NOT_FOUND") return { type: "gone" };

  return {
    type: "failed",
    message: code === "FORBIDDEN" ? forbidden : messageOfCode(code),
  };
}

/**
 * Never rejects. Besides the 204, which has no body, an answer counts only when
 * its body is the app's JSON, whatever its status.
 */
export async function sendDelete(id: string): Promise<DeleteOutcome> {
  try {
    const response = await fetch(`/api/documents/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (response.status === 204) return { type: "deleted" };

    const failure = errorSchema.safeParse(await response.json());
    if (failure.success) return refusal(failure.data.error.code);
  } catch {
    // The request failed, or its body is not JSON.
  }

  return { type: "failed", message: connectionError };
}
