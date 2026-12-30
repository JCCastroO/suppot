// The handlers of /api/documents (spec 07). src/app guards them with
// `adminRoute`, because a feature does not import access (ADR 0001).

import { errorResponse } from "@/shared/lib/errors";

import { documentMessages } from "../document-messages";
import { deleteDocument, listDocuments } from "./documents";

export async function getDocuments(): Promise<Response> {
  return Response.json(await listDocuments());
}

export async function removeDocument(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const deleted = await deleteDocument(id);
  if (!deleted.ok) {
    // Not the message of the Result, which is not written for the admin.
    const { code } = deleted.error;
    return errorResponse({ code, message: documentMessages[code] });
  }

  return new Response(null, { status: 204 });
}
