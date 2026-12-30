// Signing the admin in and out (ADR 0016). The log never holds the password,
// the hash or the IP.
import "server-only";
import { z } from "zod";

import { logger } from "@/shared/lib/logger";
import { err, ok, type Result } from "@/shared/lib/result";

import { takePlace } from "./login-attempts";
import { maxPasswordLength, verifyPassword } from "./password";
import { createSession, destroySession } from "./session";

// Not z.string().max(), which counts code points: npm run hash-password counts
// the length of the string. The minimum length is not enforced here.
const passwordSchema = z
  .string()
  .min(1)
  .refine((password) => password.length <= maxPasswordLength);

export type LoginErrorCode = "INVALID_CREDENTIALS" | "TOO_MANY_ATTEMPTS";

const invalidCredentials = () =>
  err("INVALID_CREDENTIALS", "The password is not correct.");

/**
 * Signs the admin in, unless the IP has used up its attempts. Only a Server
 * Action or a route handler can call it. `ip` comes from `clientIp`.
 */
export async function login(
  password: string,
  ip: string,
): Promise<Result<void, LoginErrorCode>> {
  const input = passwordSchema.safeParse(password);
  if (!input.success) return invalidCredentials();

  // Taken before the first await, so that simultaneous attempts are counted.
  const place = takePlace(ip);
  if (!place) {
    logger.warn("Blocked sign-in attempt");
    return err("TOO_MANY_ATTEMPTS", "Too many attempts. Try again later.");
  }

  try {
    if (!(await verifyPassword(input.data))) {
      place.fail();
      logger.warn("Failed sign-in attempt");
      return invalidCredentials();
    }
    await createSession();
    place.clear();
    return ok(undefined);
  } finally {
    place.free();
  }
}

/** Signs the admin out. Only a Server Action or a route handler can call it. */
export async function logout(): Promise<void> {
  await destroySession();
}
