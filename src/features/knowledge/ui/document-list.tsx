import { useId, useLayoutEffect, useRef, useState } from "react";

import { documentMessages, messageOfCode } from "../document-messages";
import { connectionError } from "./connection-error";
import { DeleteDialog } from "./delete-dialog";
import { type DeleteOutcome, sendDelete } from "./send-delete";
import { SessionEnded } from "./session-ended";
import type { ListedDocument } from "./use-document-list";

const uploadDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

// Each status has a text and a shape of its own, so color says nothing alone.
const statuses = {
  processing: { text: "Processing", icon: "M12 7v5l3 2" },
  ready: { text: "Ready", icon: "M8 12l3 3 5-6" },
  failed: { text: "Failed", icon: "M9 9l6 6M15 9l-6 6" },
} as const;

function Status({ status }: { status: ListedDocument["status"] }) {
  const { text, icon } = statuses[status];

  return (
    <span className="inline-flex items-center gap-1">
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <circle cx="12" cy="12" r="10" />
        <path d={icon} />
      </svg>
      {text}
    </span>
  );
}

type ItemProps = {
  item: ListedDocument;
  onDelete: (item: ListedDocument, opener: HTMLButtonElement) => void;
};

function DocumentItem({ item, onDelete }: ItemProps) {
  const { name, status, pageCount, errorCode, createdAt } = item;

  return (
    <li className="flex flex-col gap-1 rounded border border-zinc-500 p-3">
      <span className="font-medium break-all">{name}</span>
      <div className="flex flex-wrap gap-x-4 text-sm">
        <Status status={status} />
        {pageCount !== null && (
          <span>
            {pageCount} {pageCount === 1 ? "page" : "pages"}
          </span>
        )}
        <span>
          Uploaded{" "}
          <time dateTime={createdAt}>
            {uploadDate.format(new Date(createdAt))}
          </time>
        </span>
      </div>
      {status === "failed" && (
        <p className="text-sm">{messageOfCode(errorCode)}</p>
      )}
      {/* Not while processing: the delete would release the lock of an import
          that still runs (ADR 0003). */}
      {status !== "processing" && (
        <button
          type="button"
          aria-label={`Delete ${name}`}
          onClick={(event) => onDelete(item, event.currentTarget)}
          className="self-start rounded border border-zinc-500 px-3 py-2 text-sm"
        >
          Delete
        </button>
      )}
    </li>
  );
}

type Props = {
  /** Nothing until the first answer. */
  documents: ListedDocument[] | undefined;
  /** Whether the last request for the list failed. */
  failed: boolean;
  retry: () => void;
  deleteStarted: () => void;
  deleteEnded: (end: { removedId?: string; signedOut: boolean }) => void;
};

/** What became of the last delete. */
type Notice =
  | { type: "removed"; text: string }
  | { type: "failed"; text: string }
  | { type: "signed-out" };

function noticeOf(outcome: DeleteOutcome, name: string): Notice {
  switch (outcome.type) {
    case "deleted":
      return { type: "removed", text: `${name} was deleted.` };
    case "gone":
      return { type: "removed", text: documentMessages.NOT_FOUND };
    case "failed":
      return { type: "failed", text: outcome.message };
    case "signed-out":
      return { type: "signed-out" };
  }
}

/** The documents of the admin and their status (spec 07). */
export function DocumentList({
  documents,
  failed,
  retry,
  deleteStarted,
  deleteEnded,
}: Props) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // The document that the dialog asks about. Kept here, so that the dialog stays
  // when a poll removes the row.
  const [asked, setAsked] = useState<ListedDocument>();
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const opener = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<"opener" | "heading">(undefined);

  // After the render that closes the dialog: what is outside it is inert until
  // then.
  useLayoutEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    focusNext.current = undefined;

    // A poll may have removed the row of the button.
    if (next === "opener" && opener.current?.isConnected) {
      opener.current.focus();
    } else {
      heading.current?.focus();
    }
  });

  function ask(item: ListedDocument, button: HTMLButtonElement) {
    if (deleting) return;
    opener.current = button;
    setAsked(item);
  }

  function cancel() {
    if (deleting) return;
    focusNext.current = "opener";
    setAsked(undefined);
  }

  async function confirm({ id, name }: ListedDocument) {
    if (deleting) return;
    setDeleting(true);
    // Removed first, so that a screen reader announces the same message again.
    setNotice(undefined);
    deleteStarted();

    const outcome = await sendDelete(id);

    const removed = outcome.type === "deleted" || outcome.type === "gone";
    deleteEnded({
      removedId: removed ? id : undefined,
      signedOut: outcome.type === "signed-out",
    });
    focusNext.current = removed ? "heading" : "opener";
    setNotice(noticeOf(outcome, name));
    setAsked(undefined);
    setDeleting(false);
  }

  return (
    <section
      aria-labelledby={headingId}
      className="flex w-full flex-col items-start gap-3"
    >
      <h2
        ref={heading}
        id={headingId}
        tabIndex={-1}
        className="text-xl font-semibold"
      >
        Uploaded files
      </h2>
      {/* Always there: a screen reader announces what changes inside it. Not a
          `status` role, which the loading text has. */}
      <p aria-live="polite" aria-atomic="true" className="break-all">
        {notice?.type === "removed" && notice.text}
      </p>
      {notice?.type === "signed-out" && <SessionEnded />}
      {notice?.type === "failed" && <p role="alert">{notice.text}</p>}
      {failed && (
        <>
          <p role="alert">{connectionError}</p>
          <button
            type="button"
            onClick={retry}
            className="rounded border border-zinc-500 px-3 py-2"
          >
            Try again
          </button>
        </>
      )}
      {!documents && !failed && <p role="status">Loading documents…</p>}
      {documents?.length === 0 && <p>No documents yet.</p>}
      {documents && documents.length > 0 && (
        <ul className="flex w-full flex-col gap-3">
          {documents.map((item) => (
            <DocumentItem key={item.id} item={item} onDelete={ask} />
          ))}
        </ul>
      )}
      {asked && (
        <DeleteDialog
          name={asked.name}
          deleting={deleting}
          onConfirm={() => confirm(asked)}
          onCancel={cancel}
          onClosed={() => setAsked(undefined)}
        />
      )}
    </section>
  );
}
