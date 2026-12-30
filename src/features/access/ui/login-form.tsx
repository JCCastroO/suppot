"use client";

import { useActionState, useId } from "react";

import { signIn, type SignInState } from "../server/actions";

const messages: Record<NonNullable<SignInState>, string> = {
  INVALID_CREDENTIALS: "Incorrect password.",
  TOO_MANY_ATTEMPTS: "Too many attempts. Try again in 15 minutes.",
  UNEXPECTED: "Something went wrong. Try again.",
};

// Next.js keeps a page that was left in the DOM, hidden. React runs this cleanup
// then, so that a typed password does not stay there.
const resetWhenHidden = (form: HTMLFormElement | null) => () => form?.reset();

export function LoginForm() {
  // React empties the field after each attempt: the form has an action.
  const [error, formAction, isPending] = useActionState(signIn, undefined);
  const passwordId = useId();
  const errorId = useId();
  // Removed while an attempt runs, so that the same message is announced again.
  const message = !isPending && error ? messages[error] : undefined;

  return (
    <form
      ref={resetWhenHidden}
      action={formAction}
      className="flex flex-col items-start gap-3"
    >
      <label htmlFor={passwordId}>Password</label>
      <input
        id={passwordId}
        name="password"
        type="password"
        autoComplete="current-password"
        required
        aria-describedby={message ? errorId : undefined}
        className="rounded border border-zinc-500 px-3 py-2"
      />
      {message && (
        <p id={errorId} role="alert">
          {message}
        </p>
      )}
      <button type="submit" className="rounded border border-zinc-500 px-3 py-2">
        Sign in
      </button>
    </form>
  );
}
