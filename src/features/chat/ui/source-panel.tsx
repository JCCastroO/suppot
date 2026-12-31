// The source of a citation (spec 10, requirement 3). The document name and the
// excerpt come from an uploaded PDF, so they are only ever rendered as text.

import { type ReactNode, useId, useLayoutEffect, useRef } from "react";

import type { ChatSource } from "../chat-events";
import { secondaryButton } from "./button-styles";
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
      // At the right edge, over the full height. `open:`, because `flex` alone
      // would also show a closed dialog.
      className="m-0 ml-auto h-dvh max-h-none w-full max-w-[520px] flex-col border-0 bg-background p-0 text-ink backdrop:bg-ink/50 open:flex"
    >
      <div className="flex items-start justify-between gap-4 bg-highlight p-5 lg:px-10 lg:pt-10 lg:pb-8">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h2
            id={titleId}
            className="text-[28px] leading-[1.2] font-semibold tracking-[-0.02em] wrap-anywhere"
          >
            {source.documentName}
          </h2>
          <p id={pageId} className="leading-[1.3] font-medium">
            {chatTexts.sourcePage(source)}
          </p>
        </div>
        <button
          ref={closeButton}
          type="button"
          onClick={onClose}
          className={secondaryButton}
        >
          {chatTexts.closeSource}
        </button>
      </div>
      {/* Takes the focus, so that the keyboard can scroll it. */}
      <div
        role="region"
        aria-label={chatTexts.excerpt}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto p-5 text-[17px] leading-[1.65] wrap-anywhere whitespace-pre-wrap focus-visible:-outline-offset-3 lg:px-10 lg:pt-8 lg:pb-10"
      >
        {source.excerpt}
      </div>
      {children}
    </dialog>
  );
}
