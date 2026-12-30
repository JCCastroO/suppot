import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeAdminEnv } from "./support/admin-env";

const secret = fakeAdminEnv.SESSION_SECRET;

// The configuration is cached once read, so each call loads it again.
async function load() {
  vi.resetModules();
  return (await import("@/shared/lib/derive-key")).deriveKey;
}

const hmac = (key: string | Buffer, data: string | Buffer) =>
  createHmac("sha256", key).update(data).digest();

beforeEach(() => vi.stubEnv("SESSION_SECRET", secret));
afterEach(() => vi.unstubAllEnvs());

describe("deriveKey", () => {
  it("gives the same key for the same secret and label", async () => {
    const first = (await load())("visitor-cookie");
    const second = (await load())("visitor-cookie");

    expect(second.equals(first)).toBe(true);
  });

  it("gives different keys for different labels", async () => {
    const deriveKey = await load();

    expect(deriveKey("visitor-cookie").equals(deriveKey("ip-hash"))).toBe(
      false,
    );
  });

  it("gives different keys for different secrets", async () => {
    const first = (await load())("visitor-cookie");
    vi.stubEnv("SESSION_SECRET", "another-fake-secret-for-tests-only");

    expect((await load())("visitor-cookie").equals(first)).toBe(false);
  });

  // RFC 5869 by hand: extract with an empty salt, then one block of expand.
  it.each(["visitor-cookie", "ip-hash"] as const)(
    "is HKDF-SHA256 of SESSION_SECRET with the label %s, 32 bytes long",
    async (label) => {
      const extracted = hmac(Buffer.alloc(32), secret);
      const expected = hmac(extracted, `${label}\u0001`);

      expect((await load())(label)).toEqual(expected);
    },
  );

  it("fails with a configuration error without a secret", async () => {
    vi.stubEnv("SESSION_SECRET", "");
    const deriveKey = await load();

    expect(() => deriveKey("visitor-cookie")).toThrowError(
      expect.objectContaining({ name: "ConfigError" }),
    );
  });
});
