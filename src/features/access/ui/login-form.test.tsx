// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LoginForm } from "./login-form";

const { signIn } = vi.hoisted(() => ({ signIn: vi.fn() }));

// The real actions run on the server only.
vi.mock("../server/actions", () => ({ signIn }));

afterEach(() => {
  cleanup();
  signIn.mockReset();
});

const field = () => screen.getByLabelText<HTMLInputElement>("Password");

function submit(password: string) {
  fireEvent.change(field(), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("LoginForm", () => {
  it("has a labelled password field, a submit button and no message", () => {
    render(<LoginForm />);

    expect(field().type).toBe("password");
    expect(screen.getByRole("button", { name: "Sign in" })).toHaveProperty(
      "type",
      "submit",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["INVALID_CREDENTIALS", "Incorrect password."],
    ["TOO_MANY_ATTEMPTS", "Too many attempts. Try again in 15 minutes."],
    ["UNEXPECTED", "Something went wrong. Try again."],
  ])("shows one message for %s and empties the field", async (code, text) => {
    signIn.mockResolvedValue(code);
    render(<LoginForm />);

    submit("a wrong password");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(text);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(field().value).toBe("");
    expect(field().getAttribute("aria-describedby")).toBe(alert.id);
  });

  it("sends the typed password to the action", async () => {
    signIn.mockResolvedValue("INVALID_CREDENTIALS");
    render(<LoginForm />);

    submit("a typed password");
    await screen.findByRole("alert");

    const formData = signIn.mock.calls[0][1] as FormData;
    expect(formData.get("password")).toBe("a typed password");
  });

  it("removes the message while the next attempt runs", async () => {
    // So that a screen reader announces the same message again.
    signIn.mockResolvedValueOnce("INVALID_CREDENTIALS");
    render(<LoginForm />);
    submit("a wrong password");
    await screen.findByRole("alert");
    let finish: (code: string) => void = () => {};
    signIn.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

    submit("another wrong password");

    await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    finish("INVALID_CREDENTIALS");
    await screen.findByRole("alert");
  });

  it("empties the field when the page is hidden", () => {
    const { rerender } = render(
      <Activity mode="visible">
        <LoginForm />
      </Activity>,
    );
    const input = field();
    fireEvent.change(input, { target: { value: "a typed password" } });

    rerender(
      <Activity mode="hidden">
        <LoginForm />
      </Activity>,
    );

    expect(input.isConnected).toBe(true);
    expect(input.value).toBe("");
  });
});
