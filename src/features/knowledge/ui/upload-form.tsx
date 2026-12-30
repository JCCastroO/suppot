import { type SubmitEvent, useId, useRef, useState } from "react";

import { maxPdfBytes } from "../document-limits";
import { documentMessages } from "../document-messages";
import { connectionError } from "./connection-error";
import { sendUpload, type UploadOutcome } from "./send-upload";

type Props = {
  /** Whether the list already shows the document of the running upload. */
  listed: boolean;
  onStart: () => void;
  onEnd: (end: { signedOut: boolean }) => void;
};

function UploadError({ outcome }: { outcome: UploadOutcome }) {
  switch (outcome.type) {
    case "uploaded":
      return null;
    case "signed-out":
      return (
        <p role="alert">
          {/* A full load, which also drops the pages kept in memory. */}
          Your session ended.{" "}
          <a href="/admin/login" className="underline">
            Sign in again.
          </a>
        </p>
      );
    case "refused":
      return <p role="alert">{outcome.message}</p>;
    case "no-connection":
      return <p role="alert">{connectionError}</p>;
  }
}

/** The file field of the documents page, and what became of the upload. */
export function UploadForm({ listed, onStart, onEnd }: Props) {
  const fieldId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<UploadOutcome>();

  function refuse(code: "INVALID_INPUT" | "DOCUMENT_TOO_LARGE") {
    setOutcome({ type: "refused", message: documentMessages[code] });
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    // Removed first, so that a screen reader announces the same message again.
    setOutcome(undefined);

    const file = field.current?.files?.[0];
    if (!file) return refuse("INVALID_INPUT");
    // Not sent: the server would refuse it after the whole transfer.
    if (file.size > maxPdfBytes) return refuse("DOCUMENT_TOO_LARGE");

    setRunning(true);
    onStart();
    const result = await sendUpload(file);
    setRunning(false);
    setOutcome(result);
    if (result.type === "uploaded" && field.current) field.current.value = "";
    onEnd({ signedOut: result.type === "signed-out" });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <div className="flex flex-col items-start gap-1">
        <label htmlFor={fieldId} className="font-medium">
          PDF file
        </label>
        <input
          ref={field}
          id={fieldId}
          name="file"
          type="file"
          accept="application/pdf,.pdf"
          className="max-w-full"
        />
      </div>
      <button
        type="submit"
        disabled={running}
        className="self-start rounded border border-zinc-500 px-3 py-2 disabled:opacity-50"
      >
        Upload
      </button>
      {/* Always there: a screen reader announces what changes inside it. */}
      <p role="status" className="break-all">
        {running && !listed && "Uploading…"}
        {outcome?.type === "uploaded" && `${outcome.name} is ready.`}
      </p>
      {outcome && <UploadError outcome={outcome} />}
    </form>
  );
}
