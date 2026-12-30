// The list of GET /api/documents, requested again while a document is processing
// or an upload is running (spec 07). It runs in the browser, so it imports no
// server code.
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

const pollMs = 3000;

export const documentSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(["processing", "ready", "failed"]),
  pageCount: z.number().nullable(),
  errorCode: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

const documentsSchema = z.array(documentSchema);

export type ListedDocument = z.infer<typeof documentSchema>;

// "signed-out": an upload or a delete was refused for lack of a session. Nothing
// is requested then, because its 401 would leave the page, and with it the
// message.
type Session = "idle" | "uploading" | "signed-out";

const idsOf = (list: ListedDocument[]) => new Set(list.map(({ id }) => id));

export function useDocumentList() {
  // Nothing until the first answer.
  const [documents, setDocuments] = useState<ListedDocument[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<Session>("idle");
  // Whether the list has shown the document of the running upload.
  const [uploadListed, setUploadListed] = useState(false);
  // The documents of the first answer during the running upload: none of them is
  // taken for its own.
  const knownIds = useRef<Set<string>>(undefined);
  // Left out of every later answer: one that was requested before the delete
  // still has them. An id is never used again.
  const removedIds = useRef(new Set<string>());
  const deleting = useRef(false);

  // The cleanup also runs when Next.js hides a page that was left. A change of
  // `session` or `attempt` aborts the running request and starts a new one.
  useEffect(() => {
    if (session === "signed-out") return;

    const uploading = session === "uploading";
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // The next request is planned after the answer, so none overlap.
    async function load() {
      try {
        const response = await fetch("/api/documents", { signal });
        if (signal.aborted) return;
        if (response.status === 401) {
          // The upload reports its own 401, with a link instead of a redirect.
          if (uploading) return;
          // So does the delete. Asked again, in case it ends otherwise.
          if (deleting.current) {
            timer = setTimeout(load, pollMs);
            return;
          }
          // A full load, which also drops the pages kept in memory. This file
          // cannot import next/navigation: the scripts load it through
          // index.ts.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign("/admin/login");
          return;
        }
        if (!response.ok) throw new Error(`Status ${response.status}`);

        const answer = documentsSchema.parse(await response.json());
        if (signal.aborted) return;
        const list = answer.filter(({ id }) => !removedIds.current.has(id));
        setDocuments(list);
        setFailed(false);

        const processing = list.filter(({ status }) => status === "processing");
        if (uploading) {
          const known = (knownIds.current ??= idsOf(list));
          if (processing.some(({ id }) => !known.has(id))) {
            setUploadListed(true);
          }
        }
        if (uploading || processing.length > 0) {
          timer = setTimeout(load, pollMs);
        }
      } catch {
        if (signal.aborted) return;
        // The admin reads one message for every cause.
        setFailed(true);
        if (uploading) timer = setTimeout(load, pollMs);
      }
    }

    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [attempt, session]);

  function retry() {
    // Removed first, so that a screen reader announces the same message again.
    setFailed(false);
    setSession((current) => (current === "signed-out" ? "idle" : current));
    setAttempt((previous) => previous + 1);
  }

  /** Polls the list until `uploadEnded`. */
  function uploadStarted() {
    // Not the shown list: nothing polls it while idle, so a document that started
    // elsewhere since would be taken for this one. If the first answer already
    // holds this one, it is not recognised, and the end of the request ends
    // "Uploading".
    knownIds.current = undefined;
    setUploadListed(false);
    setSession("uploading");
  }

  /** Requests the list once more, unless the session ended. */
  function uploadEnded({ signedOut }: { signedOut: boolean }) {
    setSession(signedOut ? "signed-out" : "idle");
    setAttempt((previous) => previous + 1);
  }

  /** A 401 to the list does not leave the page until `deleteEnded`. */
  function deleteStarted() {
    deleting.current = true;
  }

  /** `removedId` is the document that is no longer there, if one is not. */
  function deleteEnded({
    removedId,
    signedOut,
  }: {
    removedId?: string;
    signedOut: boolean;
  }) {
    deleting.current = false;
    if (signedOut) setSession("signed-out");
    if (removedId === undefined) return;

    removedIds.current.add(removedId);
    setDocuments((list) => list?.filter(({ id }) => id !== removedId));
    // The session is there again, so the list is polled again.
    setSession((current) => (current === "signed-out" ? "idle" : current));
  }

  return {
    documents,
    failed,
    retry,
    uploadListed,
    uploadStarted,
    uploadEnded,
    deleteStarted,
    deleteEnded,
  };
}
