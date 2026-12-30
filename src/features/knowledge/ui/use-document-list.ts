// The list of GET /api/documents, requested again while a document is processing
// (spec 07). It runs in the browser, so it imports no server code.
import { useEffect, useState } from "react";
import { z } from "zod";

const pollMs = 3000;

const documentsSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    status: z.enum(["processing", "ready", "failed"]),
    pageCount: z.number().nullable(),
    errorCode: z.string().nullable(),
    createdAt: z.iso.datetime(),
  }),
);

export type ListedDocument = z.infer<typeof documentsSchema>[number];

export function useDocumentList() {
  // Nothing until the first answer.
  const [documents, setDocuments] = useState<ListedDocument[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // The cleanup also runs when Next.js hides a page that was left.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // The next request is planned after the answer, so none overlap.
    async function load() {
      try {
        const response = await fetch("/api/documents", { signal });
        if (signal.aborted) return;
        if (response.status === 401) {
          // A full load, which also drops the pages kept in memory. This file
          // cannot import next/navigation: the scripts load it through
          // index.ts.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign("/admin/login");
          return;
        }
        if (!response.ok) throw new Error(`Status ${response.status}`);

        const list = documentsSchema.parse(await response.json());
        if (signal.aborted) return;
        setDocuments(list);
        setFailed(false);
        if (list.some(({ status }) => status === "processing")) {
          timer = setTimeout(load, pollMs);
        }
      } catch {
        // The admin reads one message for every cause.
        if (!signal.aborted) setFailed(true);
      }
    }

    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [attempt]);

  function retry() {
    // Removed first, so that a screen reader announces the same message again.
    setFailed(false);
    setAttempt((previous) => previous + 1);
  }

  return { documents, failed, retry };
}
