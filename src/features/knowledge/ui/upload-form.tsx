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

function SessionEnded() {
  return (
    <p role="alert">
      {/* A full load, which also drops the pages kept in memory. */}
      Your session ended.{" "}
      <a href="/admin/login" className="underline">
        Sign in again.
      </a>
    </p>
  );
}

function UploadError({ outcome }: { outcome: UploadOutcome }) {
  switch (outcome.type) {
    case "uploaded":
    // Shown apart, because it stays until a file is sent again.
    case "signed-out":
      return null;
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
  const [submits, setSubmits] = useState(0);
  // Kept when a file is refused without a request: the list stays unpolled.
  const [sessionEnded, setSessionEnded] = useState(false);

  function refuse(code: "INVALID_INPUT" | "DOCUMENT_TOO_LARGE") {
    setOutcome({ type: "refused", message: documentMessages[code] });
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (running) return;
    setOutcome(undefined);
    // A new alert for each submit, so that a screen reader also announces a
    // message that is the same as the last one.
    setSubmits((previous) => previous + 1);

    const file = field.current?.files?.[0];
    if (!file) return refuse("INVALID_INPUT");
    // Not sent: the server would refuse it after the whole transfer.
    if (file.size > maxPdfBytes) return refuse("DOCUMENT_TOO_LARGE");

    setSessionEnded(false);
    setRunning(true);
    onStart();
    const result = await sendUpload(file);
    setRunning(false);
    setOutcome(result);
    setSessionEnded(result.type === "signed-out");
    // Not a file that was chosen while this one was sent.
    if (result.type === "uploaded" && field.current?.files?.[0] === file) {
      field.current.value = "";
    }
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
      {sessionEnded && <SessionEnded />}
      {outcome && <UploadError key={submits} outcome={outcome} />}
    </form>
  );
}
