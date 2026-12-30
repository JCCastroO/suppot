import { useId, useLayoutEffect, useRef } from "react";

type Props = {
  name: string;
  /** Whether the request is running. Nothing can be pressed then. */
  deleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** The browser closed the dialog by itself. */
  onClosed: () => void;
};

const button =
  "rounded border border-zinc-500 px-3 py-2 aria-disabled:opacity-50";

/** Asks before a document is deleted (spec 07). Open while it is rendered. */
export function DeleteDialog({
  name,
  deleting,
  onConfirm,
  onCancel,
  onClosed,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const textId = useId();

  // The cleanup also runs when Next.js hides a page that was left.
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={textId}
      // Canceled here, because a browser may not let `cancel` be canceled twice
      // in a row.
      onKeyDown={(event) => {
        if (deleting && event.key === "Escape") event.preventDefault();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      // The event comes late: the dialog may be open again.
      onClose={() => {
        if (!dialog.current?.open) onClosed();
      }}
      className="m-auto w-full max-w-md rounded border border-zinc-500 bg-background p-6 text-foreground backdrop:bg-black/50"
    >
      <h2 id={titleId} className="text-lg font-semibold break-all">
        Delete {name}?
      </h2>
      <p id={textId} className="mt-2">
        It will no longer be used in new answers. Past conversations keep the
        excerpts they quoted.
      </p>
      {/* In the dialog, because what is outside a modal dialog is inert. */}
      <p role="status" className="mt-2">
        {deleting && "Deleting…"}
      </p>
      <div className="mt-2 flex justify-end gap-3">
        {/* Not `disabled`, which would take the focus away. */}
        <button
          type="button"
          aria-disabled={deleting}
          onClick={onCancel}
          className={button}
        >
          Cancel
        </button>
        <button
          type="button"
          aria-disabled={deleting}
          onClick={onConfirm}
          className={button}
        >
          Delete
        </button>
      </div>
    </dialog>
  );
}
