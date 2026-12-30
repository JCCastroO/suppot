"use client";

import { DocumentList } from "./document-list";
import { UploadForm } from "./upload-form";
import { useDocumentList } from "./use-document-list";

/** The upload of the admin and the documents with their status (spec 07). */
export function DocumentsPanel() {
  const { uploadListed, uploadStarted, uploadEnded, ...list } =
    useDocumentList();

  return (
    <div className="flex w-full max-w-2xl flex-col gap-6">
      <UploadForm
        listed={uploadListed}
        onStart={uploadStarted}
        onEnd={uploadEnded}
      />
      <DocumentList {...list} />
    </div>
  );
}
