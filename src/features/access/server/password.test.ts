import { hash as argon2Hash, verify } from "@node-rs/argon2";
import { describe, expect, it, vi } from "vitest";

import { adminPasswordSchema } from "@/shared/config/admin-password";

import { hashPassword } from "./password";

// The real library, with its calls recorded.
vi.mock("@node-rs/argon2", async (importOriginal) => {
  const library = await importOriginal<typeof import("@node-rs/argon2")>();
  return { ...library, hash: vi.fn(library.hash) };
});

async function hashOf(password: string): Promise<string> {
  const result = await hashPassword(password);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("hashPassword", () => {
  it("uses Argon2id with 19 MiB, 2 iterations and parallelism 1", async () => {
    const hash = await hashOf("correct horse battery");

    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(
      adminPasswordSchema.safeParse({ ADMIN_PASSWORD_HASH: hash }).success,
    ).toBe(true);
    expect(await verify(hash, "correct horse battery")).toBe(true);
    expect(await verify(hash, "correct horse batterY")).toBe(false);
  });

  it("sets the parameters itself, not by the library's defaults", async () => {
    // The defaults are the same today, so the hash alone does not show this.
    await hashOf("correct horse battery");

    expect(argon2Hash).toHaveBeenLastCalledWith("correct horse battery", {
      algorithm: 2,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
  });

  it.each([12, 256])("accepts %i characters", async (length) => {
    const password = "p".repeat(length);

    expect(await verify(await hashOf(password), password)).toBe(true);
  });

  it.each([
    [0, "PASSWORD_TOO_SHORT"],
    [11, "PASSWORD_TOO_SHORT"],
    [257, "PASSWORD_TOO_LONG"],
  ])("rejects %i characters", async (length, code) => {
    const result = await hashPassword("p".repeat(length));

    expect(result).toMatchObject({ ok: false, error: { code } });
  });

  it("does not trim the password", async () => {
    // 12 characters only with its spaces.
    const hash = await hashOf("  eight..  \t");

    expect(await verify(hash, "  eight..  \t")).toBe(true);
    expect(await verify(hash, "eight..")).toBe(false);
  });
});
