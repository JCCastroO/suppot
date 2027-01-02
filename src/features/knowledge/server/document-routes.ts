// The handlers of /api/documents (spec 07). src/app guards them with
// `adminRoute`, because a feature does not import access (ADR 0001).

import { after } from "next/server";

import { errorResponse } from "@/shared/lib/errors";
import { logger } from "@/shared/lib/logger";

import { documentMessages } from "../document-messages";
import { deleteDocument, listDocuments } from "./documents";
import { ingestDocument } from "./ingest-document";
import { readUpload } from "./read-upload";

// Below the 240 seconds that Azure Container Apps gives a request (ADR 0018).
const requestLimitMs = 230_000;

// Not the message of the Result, which is not written for the admin.
const refusal = (code: keyof typeof documentMessages) =>
  errorResponse({ code, message: documentMessages[code] });

export async function getDocuments(): Promise<Response> {
  return Response.json(await listDocuments());
}

/**
 * Imports the PDF of the `file` field and answers once that has ended. The
 * signal of the request is not passed on: an admin who leaves after the file
 * was sent does not stop the import (ADR 0018), and a shutdown waits for it
 * (ADR 0029).
 */
export async function uploadDocument(request: Request): Promise<Response> {
  // First, so that it covers the whole request, the body included.
  const signal = AbortSignal.timeout(requestLimitMs);

  const upload = await readUpload(request, signal);
  if (!upload.ok) {
    logger.warn({ errorCode: upload.error.code }, "Upload refused");
    const response = refusal(upload.error.code);
    // The rest of the body is not read, so the connection cannot be reused.
    if (upload.stoppedEarly) response.headers.set("Connection", "close");
    return response;
  }

  const importing = ingestDocument(upload.value, signal);
  // Never rejects: Next.js would print the error without our logger (ADR 0020).
  const ended = importing.catch(() => {});
  after(() => ended);

  const imported = await importing;
  if (!imported.ok) return refusal(imported.error.code);

  return Response.json(imported.value, { status: 201 });
}

export async function removeDocument(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const deleted = await deleteDocument(id);
  if (!deleted.ok) return refusal(deleted.error.code);

  return new Response(null, { status: 204 });
}
