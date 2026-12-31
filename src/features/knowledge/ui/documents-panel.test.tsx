// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { maxPdfBytes } from "../document-limits";
import { documentMessages } from "../document-messages";
import { DocumentsPanel } from "./documents-panel";

const connectionError =
  "We couldn't reach the server. Check your connection and try again.";

const fetchMock = vi.fn<typeof fetch>();
const assign = vi.fn();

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

const processing = (id = "2", name = "new.pdf") =>
  listed({ id, name, status: "processing", pageCount: null });

const failure = (code: string, status: number) =>
  Response.json(
    { error: { code, message: "From the server.", requestId: "r" } },
    { status },
  );

// What GET answers, and the answer that each POST waits for.
let documents: object[];
let answerList: () => Promise<Response>;
let answerUpload: (response: Response) => void;
let breakUpload: (error: Error) => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("location", { assign });
  documents = [];
  answerList = async () => Response.json(documents);
  fetchMock.mockImplementation((_, init) =>
    init?.method === "POST"
      ? new Promise((resolve, reject) => {
          answerUpload = resolve;
          breakUpload = reject;
        })
      : answerList(),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  assign.mockReset();
});

const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

async function show() {
  const view = render(<DocumentsPanel />);
  await pass();
  return view;
}

const field = () => screen.getByLabelText<HTMLInputElement>("PDF file");
const button = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Upload" });
// The one of the upload comes first. The list has one while it loads.
const status = () => screen.getAllByRole("status")[0];
const alertText = () => screen.getByRole("alert").textContent;

const posts = () =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
const gets = () => fetchMock.mock.calls.length - posts().length;

const pdf = (size?: number) => {
  const file = new File(["%PDF-"], "new.pdf", { type: "application/pdf" });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  return file;
};

const choose = (file: File) =>
  fireEvent.change(field(), { target: { files: [file] } });

async function upload(file = pdf()) {
  choose(file);
  fireEvent.click(button());
  await pass();
}

async function answer(response: Response) {
  answerUpload(response);
  await pass();
}

const uploaded = () =>
  Response.json(listed({ id: "2", name: "new.pdf" }), { status: 201 });

describe("the upload form", () => {
  it("has a labelled field for one PDF and an Upload button", async () => {
    await show();

    expect(field().type).toBe("file");
    expect(field().accept).toBe("application/pdf,.pdf");
    expect(field().multiple).toBe(false);
    expect(button().disabled).toBe(false);
    expect(status().textContent).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sends the file in the field `file`", async () => {
    await show();
    const file = pdf();

    await upload(file);

    const [[url, init]] = posts();
    expect(url).toBe("/api/documents");
    const sent = (init?.body as FormData).getAll("file") as File[];
    expect(sent).toHaveLength(1);
    expect(sent[0].name).toBe("new.pdf");
  });

  it("disables the button while the request runs", async () => {
    await show();

    await upload();
    expect(button().disabled).toBe(true);
    fireEvent.submit(button().closest("form")!);
    await pass();
    expect(posts()).toHaveLength(1);
    expect(button().disabled).toBe(true);

    await answer(uploaded());
    expect(button().disabled).toBe(false);
  });

  it("asks for a file when none is chosen, without a request", async () => {
    await show();

    fireEvent.click(button());
    await pass();

    expect(alertText()).toBe(documentMessages.INVALID_INPUT);
    expect(posts()).toHaveLength(0);
  });

  it("refuses a file above 10 MB without sending it", async () => {
    await show();

    await upload(pdf(maxPdfBytes + 1));

    expect(alertText()).toBe(documentMessages.DOCUMENT_TOO_LARGE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(status().textContent).toBe("");
    expect(button().disabled).toBe(false);
  });

  it.each([
    ["no file", undefined, documentMessages.INVALID_INPUT],
    [
      "a file above 10 MB",
      pdf(maxPdfBytes + 1),
      documentMessages.DOCUMENT_TOO_LARGE,
    ],
  ])(
    "replaces the alert when %s is refused again, so it is announced",
    async (_, file, message) => {
      await show();
      if (file) choose(file);
      fireEvent.click(button());
      const first = screen.getByRole("alert");

      fireEvent.click(button());

      expect(first.isConnected).toBe(false);
      expect(alertText()).toBe(message);
    },
  );

  it("sends a file of exactly 10 MB", async () => {
    await show();

    await upload(pdf(maxPdfBytes));

    expect(posts()).toHaveLength(1);
  });

  it("shows the document as ready and clears the field on success", async () => {
    await show();
    const cleared = vi.fn();
    await upload();
    Object.defineProperty(field(), "value", {
      configurable: true,
      get: () => "C:\\fakepath\\new.pdf",
      set: cleared,
    });
    documents = [listed({ id: "2", name: "new.pdf" })];

    await answer(uploaded());

    expect(cleared).toHaveBeenCalledExactlyOnceWith("");
    expect(status().textContent).toBe("new.pdf is ready.");
    expect(screen.getByRole("listitem").textContent).toContain("Ready");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not clear a file chosen while the upload runs", async () => {
    await show();
    await upload();
    choose(new File(["%PDF-"], "next.pdf", { type: "application/pdf" }));
    const cleared = vi.fn();
    Object.defineProperty(field(), "value", {
      configurable: true,
      get: () => "C:\\fakepath\\next.pdf",
      set: cleared,
    });

    await answer(uploaded());

    expect(cleared).not.toHaveBeenCalled();
    expect(status().textContent).toBe("new.pdf is ready.");
  });

  it("keeps the chosen file after a failure", async () => {
    await show();
    await upload();
    const cleared = vi.fn();
    Object.defineProperty(field(), "value", {
      configurable: true,
      get: () => "C:\\fakepath\\new.pdf",
      set: cleared,
    });

    await answer(failure("PROCESSING_BUSY", 409));

    expect(cleared).not.toHaveBeenCalled();
  });

  it.each(Object.entries(documentMessages))(
    "announces the message of %s",
    async (code, message) => {
      await show();
      await upload();

      await answer(failure(code, 400));

      expect(alertText()).toBe(message);
      expect(status().textContent).toBe("");
    },
  );

  it.each(["SOMETHING_NEW", "toString"])(
    "shows the generic message for the unknown code %s",
    async (code) => {
      await show();
      await upload();

      await answer(failure(code, 418));

      expect(alertText()).toBe(documentMessages.INTERNAL_ERROR);
    },
  );

  it.each([502, 504])(
    "shows the message of the app's JSON with status %i",
    async (statusCode) => {
      await show();
      await upload();

      await answer(failure("EMBEDDING_FAILED", statusCode));

      expect(alertText()).toBe(documentMessages.EMBEDDING_FAILED);
    },
  );

  it("says that the monthly budget is reached", async () => {
    await show();
    await upload();

    await answer(failure("DEMO_PAUSED", 503));

    expect(alertText()).toBe(
      "The monthly budget has been reached. Uploads are available again next month.",
    );
  });

  it("shows a message for a 403", async () => {
    await show();
    await upload();

    await answer(failure("FORBIDDEN", 403));

    expect(alertText()).toBe(
      "The upload was refused. Reload the page and try again.",
    );
  });

  it("removes the last message on the next submit", async () => {
    await show();
    await upload();
    await answer(failure("PROCESSING_BUSY", 409));

    fireEvent.click(button());

    expect(screen.queryByRole("alert")).toBeNull();
    expect(status().textContent).toBe("Uploading…");
  });

  it.each([
    ["a lost connection", () => breakUpload(new TypeError("fetch failed"))],
    [
      "an HTML 502",
      () => answerUpload(new Response("<html>", { status: 502 })),
    ],
    ["an HTML 504", () => answerUpload(new Response("x", { status: 504 }))],
    ["an HTML 200", () => answerUpload(new Response("<html>"))],
    ["an empty 401", () => answerUpload(new Response(null, { status: 401 }))],
    [
      "JSON of another shape",
      () => answerUpload(Response.json({}, { status: 201 })),
    ],
  ])(
    "shows the connection error and refreshes the list after %s",
    async (_, end) => {
      await show();
      await upload();
      const before = gets();
      documents = [processing()];

      end();
      await pass();

      expect(alertText()).toBe(connectionError);
      expect(gets()).toBe(before + 1);
      expect(screen.getByRole("listitem").textContent).toContain("Processing");
      // The real status is followed to its end.
      await pass(3000);
      expect(gets()).toBe(before + 2);
    },
  );
});

describe("the list during an upload", () => {
  it("is polled every 3 s although nothing is processing, then no more", async () => {
    await show();
    await upload();
    expect(gets()).toBe(2);

    await pass(2999);
    expect(gets()).toBe(2);
    await pass(1);
    expect(gets()).toBe(3);
    await pass(3000);
    expect(gets()).toBe(4);

    await answer(failure("NOT_A_PDF", 415));
    expect(gets()).toBe(5);
    await pass(60_000);
    expect(gets()).toBe(5);
  });

  it("has no overlapping requests", async () => {
    await show();
    let release: (response: Response) => void = () => {};
    answerList = () => new Promise((resolve) => (release = resolve));
    await upload();
    expect(gets()).toBe(2);

    await pass(60_000);
    expect(gets()).toBe(2);

    release(Response.json([]));
    await pass(3000);
    expect(gets()).toBe(3);
  });

  it("aborts the running request when the upload starts", async () => {
    answerList = () => new Promise(() => {});
    await show();
    const first = fetchMock.mock.calls[0][1]?.signal;

    await upload();

    expect(first?.aborted).toBe(true);
  });

  it("is still polled after a failed poll", async () => {
    await show();
    await upload();
    answerList = async () => {
      throw new TypeError("fetch failed");
    };
    await pass(3000);
    expect(alertText()).toBe(connectionError);

    answerList = async () => Response.json(documents);
    await pass(3000);

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is not polled while the page is hidden", async () => {
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <DocumentsPanel />
      </Activity>
    );
    const { rerender } = render(page("visible"));
    await pass();
    await upload();

    rerender(page("hidden"));
    const before = gets();
    await pass(60_000);
    expect(gets()).toBe(before);

    rerender(page("visible"));
    await pass(3000);
    expect(gets()).toBe(before + 2);
  });

  it("shows Uploading until it shows the new document", async () => {
    await show();
    await upload();
    expect(status().textContent).toBe("Uploading…");

    documents = [processing()];
    await pass(3000);
    expect(status().textContent).toBe("");
    expect(button().disabled).toBe(true);

    // Ready before the request ends: not uploading again.
    documents = [listed({ id: "2", name: "new.pdf" })];
    await pass(3000);
    expect(status().textContent).toBe("");
  });

  it("shows Uploading while only an older document is processing", async () => {
    documents = [processing("1", "other.pdf")];
    await show();
    await upload();
    await pass(6000);
    expect(status().textContent).toBe("Uploading…");

    await answer(failure("PROCESSING_BUSY", 409));
    expect(status().textContent).toBe("");
  });

  it("does not take a document for new that another one finished", async () => {
    await show();
    documents = [listed()];
    await upload();

    expect(status().textContent).toBe("Uploading…");
  });

  it("does not count a processing document of the first list", async () => {
    documents = [processing("1", "other.pdf")];
    let release: () => void = () => {};
    answerList = () =>
      new Promise((resolve) => {
        release = () => resolve(Response.json(documents));
      });
    await show();
    // Submitted before the list was ever seen.
    await upload();

    release();
    await pass();
    expect(status().textContent).toBe("Uploading…");

    documents = [processing(), listed()];
    await pass(3000);
    release();
    await pass();
    expect(status().textContent).toBe("");
  });

  // The list is not polled while nothing is processing, so it can be old.
  it("does not count a document that started after the list was loaded", async () => {
    await show();
    documents = [processing("1", "other.pdf")];

    await upload();

    expect(screen.getByRole("listitem").textContent).toContain("other.pdf");
    expect(status().textContent).toBe("Uploading…");
    documents = [processing(), processing("1", "other.pdf")];
    await pass(3000);
    expect(status().textContent).toBe("");
  });

  it("ends Uploading with the request when the first poll has the new document", async () => {
    await show();
    documents = [processing()];
    await upload();
    await pass(3000);
    expect(status().textContent).toBe("Uploading…");

    documents = [listed({ id: "2", name: "new.pdf" })];
    await answer(uploaded());

    expect(status().textContent).toBe("new.pdf is ready.");
  });

  it("forgets the list of the last upload on the next one", async () => {
    await show();
    await upload();
    await answer(failure("NOT_A_PDF", 415));
    // Started elsewhere between the two uploads.
    documents = [processing("9", "other.pdf")];

    await upload();

    expect(screen.getByRole("listitem").textContent).toContain("other.pdf");
    expect(status().textContent).toBe("Uploading…");
  });

  it("shows Uploading again on a second upload", async () => {
    await show();
    await upload();
    documents = [processing()];
    await pass(3000);
    documents = [listed({ id: "2" })];
    await answer(uploaded());

    await upload();

    expect(status().textContent).toBe("Uploading…");
  });
});

describe("an upload after the session ended", () => {
  const signIn = () => screen.getByRole("link", { name: "Sign in again." });

  it("shows the message with a link to the login page, and stays", async () => {
    documents = [processing("1", "other.pdf")];
    await show();
    await upload();
    const before = gets();
    // The list is refused too.
    answerList = async () => failure("UNAUTHORIZED", 401);

    await answer(failure("UNAUTHORIZED", 401));
    await pass(60_000);

    expect(alertText()).toBe("Your session ended. Sign in again.");
    expect(signIn().getAttribute("href")).toBe("/admin/login");
    expect(assign).not.toHaveBeenCalled();
    expect(gets()).toBe(before);
    expect(button().disabled).toBe(false);
  });

  it("is not redirected by a poll that is refused first", async () => {
    await show();
    answerList = async () => failure("UNAUTHORIZED", 401);
    await upload();
    await pass(60_000);
    expect(assign).not.toHaveBeenCalled();

    await answer(failure("UNAUTHORIZED", 401));

    expect(assign).not.toHaveBeenCalled();
    expect(signIn()).toBeDefined();
  });

  it.each([
    ["no file", undefined, documentMessages.INVALID_INPUT],
    [
      "a file above 10 MB",
      pdf(maxPdfBytes + 1),
      documentMessages.DOCUMENT_TOO_LARGE,
    ],
  ])(
    "keeps the link to sign in when %s is refused",
    async (_, file, message) => {
      await show();
      await upload();
      await answer(failure("UNAUTHORIZED", 401));
      // The field as the admin left it.
      fireEvent.change(field(), { target: { files: file ? [file] : [] } });

      fireEvent.click(button());

      expect(signIn()).toBeDefined();
      expect(
        screen.getAllByRole("alert").map((alert) => alert.textContent),
      ).toEqual(["Your session ended. Sign in again.", message]);
      expect(posts()).toHaveLength(1);
    },
  );

  it("removes the link to sign in when a file is sent", async () => {
    await show();
    await upload();
    await answer(failure("UNAUTHORIZED", 401));

    await upload();

    expect(screen.queryByRole("link")).toBeNull();
  });

  it("requests the list again on the next upload", async () => {
    await show();
    await upload();
    await answer(failure("UNAUTHORIZED", 401));
    const before = gets();

    await upload();

    expect(gets()).toBe(before + 1);
  });
});
