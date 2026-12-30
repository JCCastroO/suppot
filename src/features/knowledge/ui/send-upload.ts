// One file sent to POST /api/documents, and what its answer means (spec 07). It
// runs in the browser, so it imports no server code.
import { z } from "zod";

import { documentMessages } from "../document-messages";
import { documentSchema } from "./use-document-list";

const forbidden = "The upload was refused. Reload the page and try again.";

const errorSchema = z.object({ error: z.object({ code: z.string() }) });

export type UploadOutcome =
  | { type: "uploaded"; name: string }
  | { type: "refused"; message: string }
  | { type: "signed-out" }
  | { type: "no-connection" };

function refusal(code: string): UploadOutcome {
  if (code === "UNAUTHORIZED") return { type: "signed-out" };
  if (code === "FORBIDDEN") return { type: "refused", message: forbidden };

  return {
    type: "refused",
    message: Object.hasOwn(documentMessages, code)
      ? documentMessages[code as keyof typeof documentMessages]
      : documentMessages.INTERNAL_ERROR,
  };
}

/**
 * Never rejects. An answer counts only when its body is the app's JSON, whatever
 * its status: a 502 or a 504 can come from the app or from Azure.
 */
export async function sendUpload(file: File): Promise<UploadOutcome> {
  const body = new FormData();
  body.append("file", file);

  try {
    const response = await fetch("/api/documents", { method: "POST", body });
    const answer: unknown = await response.json();

    const failure = errorSchema.safeParse(answer);
    if (failure.success) return refusal(failure.data.error.code);

    const document = documentSchema.safeParse(answer);
    if (response.ok && document.success) {
      return { type: "uploaded", name: document.data.name };
    }
  } catch {
    // The request failed, or its body is not JSON.
  }

  return { type: "no-connection" };
}
