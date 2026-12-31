// The source of a citation (spec 10, requirement 3). The document name and the
// excerpt come from an uploaded PDF, so they are only ever rendered as text.

import { type ReactNode, useId, useLayoutEffect, useRef } from "react";

import type { ChatSource } from "../chat-events";
import { chatTexts } from "./chat-texts";

type Props = {
  source: ChatSource;
  onClose: () => void;
  /** Inside the dialog, as the page outside it is inert. */
  children?: ReactNode;
};

/** A modal dialog, open while it is rendered. */
export function SourcePanel({ source, onClose, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const pageId = useId();

  // What has the focus on opening gets it back: the citation button.
  useLayoutEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement as HTMLElement | null;
    element.showModal();
    closeButton.current!.focus();
    return () => {
      element.close();
      opener?.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={pageId}
      // The browser closes the dialog on Escape. The event comes late: the
      // dialog may be open again.
      onClose={() => {
        if (!dialog.current?.open) onClose();
      }}
      // `open:`, because `flex` alone would also show a closed dialog.
      className="m-auto max-h-[80dvh] w-full max-w-lg flex-col gap-3 rounded border border-zinc-500 bg-background p-6 text-foreground backdrop:bg-black/50 open:flex"
    >
      <h2 id={titleId} className="text-lg font-semibold break-all">
        {source.documentName}
      </h2>
      <p id={pageId}>{chatTexts.sourcePage(source)}</p>
      {/* Takes the focus, so that the keyboard can scroll it. */}
      <div
        role="region"
        aria-label={chatTexts.excerpt}
        tabIndex={0}
        className="min-h-0 overflow-y-auto break-words whitespace-pre-wrap"
      >
        {source.excerpt}
      </div>
      <button
        ref={closeButton}
        type="button"
        onClick={onClose}
        className="self-end rounded border border-zinc-500 px-3 py-2"
      >
        {chatTexts.closeSource}
      </button>
      {children}
    </dialog>
  );
}
