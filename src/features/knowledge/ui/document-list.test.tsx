// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { documentMessages } from "../document-messages";
import { DocumentList } from "./document-list";
import { useDocumentList } from "./use-document-list";

const connectionError =
  "We couldn't reach the server. Check your connection and try again.";

const fetchMock = vi.fn<typeof fetch>();
const assign = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  // jsdom does not let `location.assign` be replaced, only all of `location`.
  vi.stubGlobal("location", { assign });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  assign.mockReset();
});

// Noon by the local clock, so that the shown day is the same in every time zone.
const createdAt = new Date(2026, 2, 14, 12).toISOString();

const listed = (fields: Record<string, unknown> = {}) => ({
  id: "1",
  name: "manual.pdf",
  status: "ready",
  pageCount: 3,
  errorCode: null,
  createdAt,
  ...fields,
});

const processing = () =>
  listed({ status: "processing", pageCount: null });

const answerWith = (...documents: object[]) =>
  fetchMock.mockImplementation(async () => Response.json(documents));

/** The list with its data, as the page shows it, without the upload. */
function LoadedList() {
  return <DocumentList {...useDocumentList()} />;
}

/** Lets the given time pass, and what is waiting for an answer finish. */
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

async function show() {
  const view = render(<LoadedList />);
  await pass();
  return view;
}

const item = () => screen.getByRole("listitem");
const retryButton = () => screen.getByRole("button", { name: "Try again" });

describe("DocumentList", () => {
  it("shows a loading text while the first request runs", async () => {
    fetchMock.mockReturnValue(new Promise(() => {}));

    await show();

    expect(screen.getByRole("status").textContent).toBe("Loading documents…");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "/api/documents",
      expect.anything(),
    );
  });

  it("says that there are no documents", async () => {
    answerWith();

    await show();

    expect(screen.getByText("No documents yet.")).toBeDefined();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows the name, status, page count and upload date of each", async () => {
    answerWith(
      listed(),
      listed({ id: "2", name: "note.pdf", pageCount: 1 }),
    );

    await show();

    const [first, second] = screen.getAllByRole("listitem");
    expect(first.textContent).toContain("manual.pdf");
    expect(first.textContent).toContain("Ready");
    expect(first.textContent).toContain("3 pages");
    expect(first.textContent).toContain("Uploaded Mar 14, 2026");
    expect(first.querySelector("time")?.dateTime).toBe(createdAt);
    expect(second.textContent).toContain("note.pdf");
    expect(second.textContent).toContain("1 page");
    expect(second.textContent).not.toContain("1 pages");
  });

  it("leaves out an unknown page count", async () => {
    answerWith(processing());

    await show();

    expect(item().textContent).not.toContain("page");
  });

  it.each([
    ["processing", "Processing"],
    ["ready", "Ready"],
    ["failed", "Failed"],
  ])("shows %s as text and a hidden icon", async (status, text) => {
    answerWith(listed({ status }));

    await show();

    const label = screen.getByText(text);
    const icon = label.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });

  it.each([
    "NOT_A_PDF",
    "DOCUMENT_TOO_LARGE",
    "TOO_MANY_PAGES",
    "PDF_ENCRYPTED",
    "NO_TEXT_FOUND",
    "EMBEDDING_FAILED",
    "PROCESSING_TIMEOUT",
    "INTERNAL_ERROR",
  ] as const)("shows the message of %s", async (errorCode) => {
    answerWith(listed({ status: "failed", errorCode }));

    await show();

    expect(item().textContent).toContain(documentMessages[errorCode]);
  });

  it("says that the monthly budget is reached", async () => {
    answerWith(listed({ status: "failed", errorCode: "DEMO_PAUSED" }));

    await show();

    expect(item().textContent).toContain(
      "The monthly budget has been reached. Uploads are available again next month.",
    );
  });

  it.each(["SOMETHING_NEW", "toString", null])(
    "shows the generic message for the code %s",
    async (errorCode) => {
      answerWith(listed({ status: "failed", errorCode }));

      await show();

      expect(item().textContent).toContain(documentMessages.INTERNAL_ERROR);
    },
  );

  it.each([
    ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
    ["an answer that is not JSON", async () => new Response("<html>")],
    [
      "an error status",
      async () => Response.json({ error: {} }, { status: 500 }),
    ],
    ["JSON of another shape", async () => Response.json({ documents: [] })],
  ])("shows the connection error after %s", async (_, answer) => {
    fetchMock.mockImplementation(answer);

    await show();

    expect(screen.getByRole("alert").textContent).toBe(connectionError);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("No documents yet.")).toBeNull();
    expect(retryButton()).toBeDefined();
  });

  it("requests the list again with the retry button", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await show();
    answerWith(listed());

    fireEvent.click(retryButton());

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status")).toBeDefined();
    await pass();
    expect(item().textContent).toContain("manual.pdf");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("polls every 3 s while a document is processing, then stops", async () => {
    answerWith(processing());
    await show();

    await pass(2999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    answerWith(listed());
    await pass(3000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(item().textContent).toContain("Ready");

    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each(["ready", "failed"])(
    "polls while one document is processing and another is %s",
    async (status) => {
      answerWith(processing(), listed({ id: "2", status }));
      await show();

      await pass(3000);

      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["ready", "failed"])(
    "does not poll when a document is only %s",
    async (status) => {
      answerWith(listed({ status }));
      await show();

      await pass(60_000);

      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the list after a failed poll, and polls again on retry", async () => {
    answerWith(processing());
    await show();
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await pass(3000);

    expect(screen.getByRole("alert").textContent).toBe(connectionError);
    expect(item().textContent).toContain("manual.pdf");
    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fireEvent.click(retryButton());
    await pass();
    expect(screen.queryByRole("alert")).toBeNull();
    await pass(3000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("does not start a request before the last one has ended", async () => {
    answerWith(processing());
    await show();
    let answer: (response: Response) => void = () => {};
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await pass(3000);

    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    answer(Response.json([processing()]));
    await pass(2999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await pass(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("sends the admin to the login page on a 401 and stops polling", async () => {
    answerWith(processing());
    await show();
    fetchMock.mockImplementation(async () =>
      Response.json({ error: {} }, { status: 401 }),
    );
    await pass(3000);

    expect(assign).toHaveBeenCalledExactlyOnceWith("/admin/login");
    expect(screen.queryByRole("alert")).toBeNull();
    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops polling when it is removed", async () => {
    answerWith(processing());
    const { unmount } = await show();

    unmount();
    await pass(60_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // Next.js keeps a page that was left, hidden in the DOM.
  it("stops polling while it is hidden, and starts again when shown", async () => {
    answerWith(processing());
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <LoadedList />
      </Activity>
    );
    const { rerender } = render(page("visible"));
    await pass();

    rerender(page("hidden"));
    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rerender(page("visible"));
    await pass();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("removes the message when it is shown again and the list arrives", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <LoadedList />
      </Activity>
    );
    const { rerender } = render(page("visible"));
    await pass();
    expect(screen.getByRole("alert").textContent).toBe(connectionError);
    answerWith(listed());

    rerender(page("hidden"));
    rerender(page("visible"));
    await pass();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(item().textContent).toContain("manual.pdf");
  });

  it("aborts a running request when it is removed, and ignores it", async () => {
    let answer: (response: Response) => void = () => {};
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { unmount } = await show();

    unmount();
    const signal = fetchMock.mock.calls[0][1]?.signal;
    answer(Response.json({ error: {} }, { status: 401 }));
    await pass(60_000);

    expect(signal?.aborted).toBe(true);
    expect(assign).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
