"use server";

// The Server Actions of the admin's forms (ADR 0017). `route` does not cover
// them, so each one gives its log lines a request id.
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { z } from "zod";

import { clientIp } from "@/shared/lib/client-ip";
import { logger } from "@/shared/lib/logger";
import { runWithRequestId } from "@/shared/lib/request-context";

import { login, logout, type LoginErrorCode } from "./login";
import { requireAdmin } from "./session";

// Imported when an action runs: `npm run hash-password` loads this file through
// the feature's index.ts, and next/navigation cannot be loaded outside Next.js
// with the react-server condition.
const navigation = () => import("next/navigation");

/** Only a code: the form holds the messages, and no error detail leaves. */
export type SignInState = LoginErrorCode | "UNEXPECTED" | undefined;

// Anything but text is an empty password, which `login` refuses.
const passwordField = z.string().catch("");

/** Signs the admin in and opens the documents page. It needs no session. */
export async function signIn(
  _previous: SignInState,
  formData: FormData,
): Promise<SignInState> {
  return runWithRequestId(randomUUID(), async () => {
    const { redirect, unstable_rethrow } = await navigation();

    let result;
    try {
      const password = passwordField.parse(formData.get("password"));
      result = await login(password, clientIp(await headers()));
    } catch (error) {
      unstable_rethrow(error);
      logger.error({ err: error }, "Sign-in failed");
      return "UNEXPECTED";
    }
    if (!result.ok) return result.error.code;

    redirect("/admin/documents");
  });
}

/** Signs the admin out. Without a session, it only redirects. */
export async function logOut(): Promise<void> {
  await runWithRequestId(randomUUID(), async () => {
    const { redirect, unstable_rethrow } = await navigation();

    try {
      const session = await requireAdmin();
      if (session.ok) await logout();
    } catch (error) {
      unstable_rethrow(error);
      logger.error({ err: error }, "Sign-out failed");
      // Next.js shows its generic error page.
      throw error;
    }

    redirect("/admin/login");
  });
}
