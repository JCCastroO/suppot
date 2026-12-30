import { documentMessages } from "../document-messages";
import { connectionError } from "./connection-error";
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

function failureMessage(errorCode: string | null): string {
  return errorCode && Object.hasOwn(documentMessages, errorCode)
    ? documentMessages[errorCode as keyof typeof documentMessages]
    : documentMessages.INTERNAL_ERROR;
}

function DocumentItem({ item }: { item: ListedDocument }) {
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
        <p className="text-sm">{failureMessage(errorCode)}</p>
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
};

/** The documents of the admin and their status (spec 07). */
export function DocumentList({ documents, failed, retry }: Props) {
  return (
    <div className="flex w-full flex-col items-start gap-3">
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
            <DocumentItem key={item.id} item={item} />
          ))}
        </ul>
      )}
    </div>
  );
}
