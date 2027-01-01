// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { AdminNav } from "./admin-nav";

afterEach(cleanup);

const links = () =>
  screen
    .getAllByRole("link")
    .map((link) => [
      link.textContent,
      link.getAttribute("href"),
      link.getAttribute("aria-current"),
    ]);

describe("the admin navigation", () => {
  it("links to the admin pages and marks the current one", () => {
    render(<AdminNav current="/admin/documents" />);

    expect(links()).toEqual([
      ["Documents", "/admin/documents", "page"],
      ["Conversations", "/admin/conversations", null],
      ["Unanswered questions", "/admin/unanswered-questions", null],
    ]);
  });

  it("marks none on a page that is not one of them", () => {
    render(<AdminNav />);

    expect(links().map(([, , current]) => current)).toEqual([null, null, null]);
  });
});
