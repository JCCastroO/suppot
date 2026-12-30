// The admin password (ADR 0016). Only this feature uses the Argon2 library.
import "server-only";
import { hash, verify } from "@node-rs/argon2";

import { getAdminPasswordConfig } from "@/shared/config";
import { err, ok, type Result } from "@/shared/lib/result";

const minLength = 12;
export const maxPasswordLength = 256;

// Set here, so that an update of the library cannot change them.
const options = {
  // Argon2id. The library's Algorithm is a const enum, which isolatedModules
  // does not allow to be read.
  algorithm: 2,
  // In KiB: 19 MiB.
  memoryCost: 19 * 1024,
  timeCost: 2,
  parallelism: 1,
};

export type PasswordErrorCode = "PASSWORD_TOO_SHORT" | "PASSWORD_TOO_LONG";

/** The Argon2id hash of a new password, taken as it is: nothing is trimmed. */
export async function hashPassword(
  password: string,
): Promise<Result<string, PasswordErrorCode>> {
  if (password.length < minLength) {
    return err(
      "PASSWORD_TOO_SHORT",
      `The password needs at least ${minLength} characters.`,
    );
  }
  if (password.length > maxPasswordLength) {
    return err(
      "PASSWORD_TOO_LONG",
      `The password can have at most ${maxPasswordLength} characters.`,
    );
  }

  return ok(await hash(password, options));
}

/** Whether the password is the one of ADMIN_PASSWORD_HASH. */
export async function verifyPassword(password: string): Promise<boolean> {
  return verify(getAdminPasswordConfig().ADMIN_PASSWORD_HASH, password);
}
