// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { documentMessages } from "../document-messages";
import { DocumentsPanel } from "./documents-panel";

const connectionError =
  "We couldn't reach the server. Check your connection and try again.";

// jsdom has no modal dialogs. A browser sends `close` in a later task.
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) {
    this.open = true;
  },
  close(this: HTMLDialogElement) {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.dispatchEvent(new Event("close")));
  },
});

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

const scan = () =>
  listed({ id: "2", name: "scan.pdf", status: "failed", pageCount: null });
const processing = () =>
  listed({ id: "3", name: "new.pdf", status: "processing", pageCount: null });

const failure = (code: string, status: number) =>
  Response.json(
    { error: { code, message: "From the server.", requestId: "r" } },
    { status },
  );

const deleted = () => new Response(null, { status: 204 });

// What GET answers, and the answer that each DELETE waits for.
let documents: object[];
let answerList: () => Promise<Response>;
let answerDelete: (response: Response) => void;
let breakDelete: (error: Error) => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("location", { assign });
  documents = [listed(), scan()];
  answerList = async () => Response.json(documents);
  fetchMock.mockImplementation((_, init) =>
    init?.method === "DELETE"
      ? new Promise((resolve, reject) => {
          answerDelete = resolve;
          breakDelete = reject;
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

const deleteButton = (name = "manual.pdf") =>
  screen.getByRole<HTMLButtonElement>("button", { name: `Delete ${name}` });
const dialog = () => screen.getByRole<HTMLDialogElement>("dialog");
const noDialog = () => expect(screen.queryByRole("dialog")).toBeNull();
const confirmButton = () => screen.getByRole("button", { name: "Delete" });
const cancelButton = () => screen.getByRole("button", { name: "Cancel" });
const heading = () =>
  screen.getByRole("heading", { level: 2, name: "Uploaded files" });
const announcement = () =>
  document.querySelector('[aria-live="polite"]')!.textContent;
const alertText = () => screen.getByRole("alert").textContent;
const names = () =>
  screen
    .queryAllByRole("listitem")
    .map((item) => item.firstChild!.textContent);

const deletes = () =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE");
const gets = () => fetchMock.mock.calls.length - deletes().length;

async function open(name = "manual.pdf") {
  deleteButton(name).focus();
  fireEvent.click(deleteButton(name));
  await pass();
}

async function confirm(name = "manual.pdf") {
  await open(name);
  fireEvent.click(confirmButton());
  await pass();
}

async function answer(response: Response) {
  answerDelete(response);
  await pass();
}

describe("the Delete buttons", () => {
  it("are on each ready and failed document, and not on a processing one", async () => {
    documents = [processing(), listed(), scan()];

    await show();

    expect(
      screen
        .getAllByRole("button", { name: /^Delete / })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Delete manual.pdf", "Delete scan.pdf"]);
  });

  it("come after a heading that can take the focus, also without documents", async () => {
    documents = [];

    await show();

    expect(heading().tabIndex).toBe(-1);
  });
});

describe("the dialog", () => {
  it("asks about the document, without a request", async () => {
    await show();

    await open();

    expect(dialog().open).toBe(true);
    expect(
      screen.getByRole("dialog", { name: "Delete manual.pdf?" }),
    ).toBeDefined();
    expect(
      document.getElementById(dialog().getAttribute("aria-describedby")!)!
        .textContent,
    ).toBe(
      "It will no longer be used in new answers. Past conversations keep the excerpts they quoted.",
    );
    expect(deletes()).toHaveLength(0);
  });

  it.each([
    ["Cancel", () => fireEvent.click(cancelButton())],
    // What a browser sends for Escape.
    [
      "Escape",
      () => fireEvent(dialog(), new Event("cancel", { cancelable: true })),
    ],
  ])(
    "is closed by %s, with no request and the focus back on the button",
    async (_, close) => {
      await show();
      await open();
      cancelButton().focus();

      close();
      await pass();

      noDialog();
      expect(deletes()).toHaveLength(0);
      expect(document.activeElement).toBe(deleteButton());
      expect(names()).toEqual(["manual.pdf", "scan.pdf"]);
    },
  );

  it("is gone after the browser closed it by itself", async () => {
    await show();
    await open();

    dialog().close();
    await pass();

    noDialog();
    await open();
    expect(dialog().open).toBe(true);
  });

  it("stays open in strict mode", async () => {
    render(
      <StrictMode>
        <DocumentsPanel />
      </StrictMode>,
    );
    await pass();

    await open();

    expect(dialog().open).toBe(true);
  });

  // Next.js keeps a page that was left, hidden in the DOM.
  it("is closed when the page is left", async () => {
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <DocumentsPanel />
      </Activity>
    );
    const { rerender } = render(page("visible"));
    await pass();
    await open();

    rerender(page("hidden"));
    await pass();
    rerender(page("visible"));
    await pass();

    noDialog();
  });
});

describe("a confirmed delete", () => {
  it("sends one request and cannot be pressed twice", async () => {
    await show();

    await confirm();
    confirmButton().focus();
    fireEvent.click(confirmButton());
    fireEvent.click(cancelButton());
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    fireEvent(dialog(), escape);
    fireEvent(dialog(), new Event("cancel", { cancelable: true }));
    await pass();

    expect(deletes()).toEqual([["/api/documents/1", { method: "DELETE" }]]);
    expect(screen.getByRole("dialog").textContent).toContain("Deleting…");
    expect(confirmButton().getAttribute("aria-disabled")).toBe("true");
    expect(cancelButton().getAttribute("aria-disabled")).toBe("true");
    expect(escape.defaultPrevented).toBe(true);
    // Not `disabled`, so the button keeps the focus.
    expect(document.activeElement).toBe(confirmButton());
  });

  it("removes the row, announces it and focuses the heading after a 204", async () => {
    await show();
    await confirm();

    await answer(deleted());

    noDialog();
    expect(names()).toEqual(["scan.pdf"]);
    expect(announcement()).toBe("manual.pdf was deleted.");
    expect(document.activeElement).toBe(heading());
    expect(gets()).toBe(1);
  });

  it("says that there are no documents after the last one", async () => {
    documents = [listed()];
    await show();
    await confirm();

    await answer(deleted());

    expect(screen.getByText("No documents yet.")).toBeDefined();
    expect(document.activeElement).toBe(heading());
  });

  it("removes the row and says that it no longer exists after a 404", async () => {
    await show();
    await confirm();

    await answer(failure("NOT_FOUND", 404));

    noDialog();
    expect(names()).toEqual(["scan.pdf"]);
    expect(announcement()).toBe("This document no longer exists.");
    expect(document.activeElement).toBe(heading());
  });

  it.each([
    [
      "a lost connection",
      () => breakDelete(new TypeError("fetch failed")),
      connectionError,
    ],
    [
      "an HTML 502",
      () => answerDelete(new Response("<html>", { status: 502 })),
      connectionError,
    ],
    [
      "an HTML 404",
      () => answerDelete(new Response("<html>", { status: 404 })),
      connectionError,
    ],
    [
      "a 500",
      () => answerDelete(failure("INTERNAL_ERROR", 500)),
      documentMessages.INTERNAL_ERROR,
    ],
    [
      "a 403",
      () => answerDelete(failure("FORBIDDEN", 403)),
      "The delete was refused. Reload the page and try again.",
    ],
  ])("keeps the row and shows an error after %s", async (_, end, message) => {
    await show();
    await confirm();

    end();
    await pass();

    noDialog();
    expect(alertText()).toBe(message);
    expect(announcement()).toBe("");
    expect(names()).toEqual(["manual.pdf", "scan.pdf"]);
    expect(document.activeElement).toBe(deleteButton());
  });

  it("announces the same error again, and can succeed then", async () => {
    await show();
    await confirm();
    await answer(failure("INTERNAL_ERROR", 500));
    const first = screen.getByRole("alert");

    await confirm();
    expect(first.isConnected).toBe(false);
    await answer(failure("INTERNAL_ERROR", 500));
    expect(alertText()).toBe(documentMessages.INTERNAL_ERROR);

    await confirm();
    await answer(deleted());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(names()).toEqual(["scan.pdf"]);
  });

  it("clears the announcement before the next, so the same one is heard", async () => {
    await show();
    await confirm();
    await answer(failure("NOT_FOUND", 404));

    await confirm("scan.pdf");

    expect(announcement()).toBe("");
    await answer(failure("NOT_FOUND", 404));
    expect(announcement()).toBe("This document no longer exists.");
  });
});

describe("a delete after the session ended", () => {
  const signIn = () => screen.getByRole("link", { name: "Sign in again." });

  it("shows the session message with its link, and keeps the row", async () => {
    documents = [processing(), listed()];
    await show();
    await confirm();

    await answer(failure("UNAUTHORIZED", 401));
    const before = gets();
    answerList = async () => failure("UNAUTHORIZED", 401);
    await pass(60_000);

    noDialog();
    expect(alertText()).toBe("Your session ended. Sign in again.");
    expect(signIn().getAttribute("href")).toBe("/admin/login");
    expect(names()).toEqual(["new.pdf", "manual.pdf"]);
    expect(document.activeElement).toBe(deleteButton());
    expect(gets()).toBe(before);
    expect(assign).not.toHaveBeenCalled();
  });

  it("is not redirected by a poll that is refused first", async () => {
    documents = [processing(), listed()];
    await show();
    await confirm();
    answerList = async () => failure("UNAUTHORIZED", 401);
    await pass(60_000);
    expect(assign).not.toHaveBeenCalled();

    await answer(failure("UNAUTHORIZED", 401));

    expect(assign).not.toHaveBeenCalled();
    expect(signIn()).toBeDefined();
  });

  it("is redirected by a later poll when the delete did not get the 401", async () => {
    documents = [processing(), listed()];
    await show();
    await confirm();
    answerList = async () => failure("UNAUTHORIZED", 401);
    await pass(3000);

    await answer(failure("INTERNAL_ERROR", 500));
    await pass(3000);

    expect(assign).toHaveBeenCalledExactlyOnceWith("/admin/login");
  });

  it("polls again after a later delete succeeds", async () => {
    documents = [processing(), listed()];
    await show();
    await confirm();
    await answer(failure("UNAUTHORIZED", 401));
    const before = gets();

    await confirm();
    await answer(deleted());

    expect(screen.queryByRole("link")).toBeNull();
    expect(gets()).toBe(before + 1);
    await pass(3000);
    expect(gets()).toBe(before + 2);
  });
});

describe("the list around a delete", () => {
  it.each([
    ["a 204", deleted],
    ["a 404", () => failure("NOT_FOUND", 404)],
  ])(
    "does not bring the row back after %s, and is still polled",
    async (_, response) => {
      documents = [processing(), listed()];
      await show();
      await confirm();
      let release: () => void = () => {};
      // Requested before the delete ended, with the row.
      const stale = [processing(), listed()];
      answerList = () =>
        new Promise((resolve) => {
          release = () => resolve(Response.json(stale));
        });
      await pass(3000);

      await answer(response());
      release();
      await pass();

      expect(names()).toEqual(["new.pdf"]);
      const before = gets();
      await pass(3000);
      expect(gets()).toBe(before + 1);
    },
  );

  // Another admin deleted it.
  it("keeps the dialog and its focus when a poll removes the row", async () => {
    documents = [processing(), listed()];
    await show();
    await open();
    cancelButton().focus();

    documents = [processing()];
    await pass(3000);

    expect(dialog().open).toBe(true);
    expect(document.activeElement).toBe(cancelButton());
    fireEvent.click(cancelButton());
    await pass();
    noDialog();
    expect(document.activeElement).toBe(heading());
  });

  it("can still be confirmed when a poll removed the row", async () => {
    documents = [processing(), listed()];
    await show();
    await open();
    documents = [processing()];
    await pass(3000);

    fireEvent.click(confirmButton());
    await pass();
    await answer(failure("NOT_FOUND", 404));

    expect(announcement()).toBe("This document no longer exists.");
    expect(document.activeElement).toBe(heading());
  });
});
