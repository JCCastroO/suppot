import { isDeepStrictEqual } from "node:util";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";

import type { Result } from "@/shared/lib/result";

import { fakeAdminEnv } from "../../../../tests/support/admin-env";
import { login, logout } from "../index";
import { hashPassword } from "./password";
import { requireAdmin } from "./session";

const { cookies, verify } = vi.hoisted(() => ({
  cookies: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies }));
vi.mock("next/cache", () => ({ io: async () => {} }));

// The real library, so that the tests choose when a verification is replaced.
vi.mock("@node-rs/argon2", async (importOriginal) => {
  const library = await importOriginal<typeof import("@node-rs/argon2")>();
  return { ...library, verify };
});

const library =
  await vi.importActual<typeof import("@node-rs/argon2")>("@node-rs/argon2");

const password = "correct horse battery";
const wrong = "wrong horse battery";
const ip = "203.0.113.7";
const otherIp = "2001:db8::1";
const start = Date.parse("2027-01-01T08:00:00Z");
const minute = 60_000;
const window = 15 * minute;

const invalid = {
  ok: false,
  error: {
    code: "INVALID_CREDENTIALS",
    message: "The password is not correct.",
  },
};
const tooMany = {
  ok: false,
  error: {
    code: "TOO_MANY_ATTEMPTS",
    message: "Too many attempts. Try again later.",
  },
};
const signedIn = { ok: true, value: undefined };

let passwordHash: string;
let browser: string | undefined;

const store = {
  get: vi.fn((name: string) =>
    browser === undefined ? undefined : { name, value: browser },
  ),
  set: vi.fn((_name: string, value: string) => {
    browser = value || undefined;
  }),
};

const stored = () =>
  (globalThis as { suppotLoginAttempts?: Map<string, unknown> })
    .suppotLoginAttempts;

/** A verification without the cost of Argon2. */
const fakeVerify = async (_hash: string, given: string) => given === password;

/** Verifications that stay running until they are settled here. */
function holdVerifications() {
  const held: {
    resolve: (valid: boolean) => void;
    reject: (error: Error) => void;
  }[] = [];
  verify.mockImplementation(
    () =>
      new Promise<boolean>((resolve, reject) => {
        held.push({ resolve, reject });
      }),
  );
  return held;
}

async function fail(times: number, from = ip) {
  for (let i = 0; i < times; i++) {
    expect(await login(wrong, from)).toEqual(invalid);
  }
}

beforeAll(async () => {
  const result = await hashPassword(password);
  if (!result.ok) throw new Error(result.error.code);
  passwordHash = result.value;
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  vi.stubEnv("SESSION_SECRET", fakeAdminEnv.SESSION_SECRET);
  vi.stubEnv("ADMIN_PASSWORD_HASH", passwordHash);
  delete (globalThis as { suppotLoginAttempts?: unknown }).suppotLoginAttempts;
  browser = undefined;
  cookies.mockReset().mockResolvedValue(store);
  store.set.mockClear();
  verify.mockReset().mockImplementation(fakeVerify);
  // Keeps the log lines out of the test output.
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the public API", () => {
  it("has login and logout with the types of the contract", () => {
    expectTypeOf(login).parameters.toEqualTypeOf<[string, string]>();
    expectTypeOf(login).returns.toEqualTypeOf<
      Promise<Result<void, "INVALID_CREDENTIALS" | "TOO_MANY_ATTEMPTS">>
    >();
    expectTypeOf(logout).returns.toEqualTypeOf<Promise<void>>();
  });
});

describe("signing in and out", () => {
  beforeEach(() => {
    verify.mockImplementation(library.verify);
  });

  it("creates the session with the correct password", async () => {
    expect(await login(password, ip)).toEqual(signedIn);

    expect(await requireAdmin()).toMatchObject({ ok: true });
  });

  it("creates none with a wrong password", async () => {
    expect(await login(wrong, ip)).toEqual(invalid);

    expect(store.set).not.toHaveBeenCalled();
    expect(await requireAdmin()).toMatchObject({ ok: false });
  });

  it("checks the password against ADMIN_PASSWORD_HASH only", async () => {
    await login(password, ip);

    expect(verify.mock.calls).toEqual([[passwordHash, password]]);
  });

  it("rejects the password when the variable holds another hash", async () => {
    vi.stubEnv("ADMIN_PASSWORD_HASH", fakeAdminEnv.ADMIN_PASSWORD_HASH);
    // The configuration is cached once read.
    vi.resetModules();
    const fresh = await import("./login");

    expect(await fresh.login(password, ip)).toEqual(invalid);
    expect(store.set).not.toHaveBeenCalled();
  });

  it("removes the cookie on logout", async () => {
    await login(password, ip);

    await logout();

    expect(browser).toBeUndefined();
    expect(await requireAdmin()).toMatchObject({ ok: false });
  });

  it("does nothing on logout without a cookie", async () => {
    await expect(logout()).resolves.toBeUndefined();

    expect(store.set).not.toHaveBeenCalled();
  });
});

describe("invalid input", () => {
  it.each([
    ["empty", ""],
    ["257 characters", "p".repeat(257)],
    ["over 256 UTF-16 units", "\u{1F600}".repeat(129)],
  ])("refuses a password that is %s without verifying", async (_what, value) => {
    for (let i = 0; i < 6; i++) {
      expect(await login(value, ip)).toEqual(invalid);
    }

    expect(verify).not.toHaveBeenCalled();
    // None of them counted.
    await fail(5);
  });

  it.each([1, 11, 256])("verifies a password of %i characters", async (n) => {
    await login("p".repeat(n), ip);

    expect(verify).toHaveBeenCalledOnce();
  });
});

describe("the attempt limit", () => {
  it("blocks the sixth attempt, even with the correct password", async () => {
    await fail(5);

    expect(await login(password, ip)).toEqual(tooMany);
    expect(verify).toHaveBeenCalledTimes(5);
    expect(store.set).not.toHaveBeenCalled();
  });

  it("counts failures within 15 minutes of each other", async () => {
    await fail(4);
    vi.advanceTimersByTime(window - 1);
    await fail(1);

    expect(await login(password, ip)).toEqual(tooMany);
  });

  it("does not count failures older than 15 minutes", async () => {
    await fail(4);
    vi.advanceTimersByTime(window);

    await fail(4);
    expect(await login(password, ip)).toEqual(signedIn);
  });

  it("blocks for 15 minutes from the fifth failure", async () => {
    await fail(4);
    vi.advanceTimersByTime(14 * minute);
    await fail(1);

    // The first four failures have expired. The block has not.
    vi.advanceTimersByTime(window - 1);
    expect(await login(password, ip)).toEqual(tooMany);
    vi.advanceTimersByTime(1);
    expect(await login(password, ip)).toEqual(signedIn);
  });

  it("is not extended by attempts made while blocked", async () => {
    await fail(5);
    for (let i = 1; i < 15; i++) {
      vi.advanceTimersByTime(minute);
      expect(await login(i % 2 ? wrong : password, ip)).toEqual(tooMany);
    }
    vi.advanceTimersByTime(minute);

    expect(await login(password, ip)).toEqual(signedIn);
    expect(verify).toHaveBeenCalledTimes(6);
  });

  it("starts again after the block", async () => {
    await fail(5);
    vi.advanceTimersByTime(window);

    await fail(5);
    expect(await login(password, ip)).toEqual(tooMany);
  });

  it("is cleared by a successful login", async () => {
    await fail(4);
    expect(await login(password, ip)).toEqual(signedIn);

    await fail(5);
    expect(await login(password, ip)).toEqual(tooMany);
  });

  it("does not affect another IP", async () => {
    await fail(5);

    expect(await login(password, otherIp)).toEqual(signedIn);
    await fail(5, otherIp);
    expect(await login(password, ip)).toEqual(tooMany);
  });
});

describe("simultaneous attempts", () => {
  it("verifies 5 of 20 wrong attempts and refuses the other 15", async () => {
    const held = holdVerifications();

    const attempts = Array.from({ length: 20 }, () => login(wrong, ip));
    await vi.waitFor(() => expect(held).toHaveLength(5));
    held.forEach(({ resolve }) => resolve(false));
    const results = await Promise.all(attempts);

    expect(verify).toHaveBeenCalledTimes(5);
    expect(results.filter((r) => isDeepStrictEqual(r, invalid))).toHaveLength(5);
    expect(results.filter((r) => isDeepStrictEqual(r, tooMany))).toHaveLength(15);
  });

  it("counts the running attempts and the recent failures together", async () => {
    await fail(3);
    const held = holdVerifications();

    const running = [login(wrong, ip), login(wrong, ip)];

    expect(await login(password, ip)).toEqual(tooMany);
    held.forEach(({ resolve }) => resolve(false));
    await Promise.all(running);
    expect(held).toHaveLength(2);
  });

  it("keeps the places of running attempts when another one succeeds", async () => {
    const held = holdVerifications();
    const running = Array.from({ length: 5 }, () => login(wrong, ip));
    held[0].resolve(true);
    await running[0];

    // Four still run, so there is one place.
    const next = login(wrong, ip);
    expect(await login(wrong, ip)).toEqual(tooMany);

    held.slice(1).forEach(({ resolve }) => resolve(false));
    await Promise.all([...running, next]);
    // Those that failed after the success count.
    expect(await login(password, ip)).toEqual(tooMany);
  });

  it("does not forget running attempts when expired entries are removed", async () => {
    const held = holdVerifications();
    const running = Array.from({ length: 5 }, () => login(wrong, ip));
    vi.advanceTimersByTime(2 * window);

    const other = login(wrong, otherIp);

    expect(await login(password, ip)).toEqual(tooMany);
    held.forEach(({ resolve }) => resolve(false));
    await Promise.all([...running, other]);
    expect(await login(password, ip)).toEqual(tooMany);
  });
});

describe("an attempt that fails with an error", () => {
  const broken = new Error("verification broke");

  it("passes the error on, counts nothing and keeps no place", async () => {
    verify.mockRejectedValue(broken);
    for (let i = 0; i < 10; i++) {
      await expect(login(password, ip)).rejects.toBe(broken);
    }

    verify.mockImplementation(fakeVerify);
    await fail(5);
  });

  it("frees only its own place", async () => {
    const held = holdVerifications();
    const running = Array.from({ length: 5 }, () => login(wrong, ip));
    held[0].reject(broken);
    await expect(running[0]).rejects.toBe(broken);

    const next = login(wrong, ip);
    expect(await login(wrong, ip)).toEqual(tooMany);

    held.slice(1).forEach(({ resolve }) => resolve(false));
    await Promise.all([...running.slice(1), next]);
  });

  it("frees the place when the session cannot be created, and clears nothing", async () => {
    await fail(4);
    cookies.mockRejectedValueOnce(broken);

    await expect(login(password, ip)).rejects.toBe(broken);

    await fail(1);
    expect(await login(password, ip)).toEqual(tooMany);
  });
});

describe("the store of attempts", () => {
  it("is shared by two copies of the module", async () => {
    vi.resetModules();
    const first = await import("./login");
    vi.resetModules();
    const second = await import("./login");
    expect(second.login).not.toBe(first.login);

    for (let i = 0; i < 3; i++) await first.login(wrong, ip);
    for (let i = 0; i < 2; i++) await second.login(wrong, ip);

    expect(await first.login(password, ip)).toEqual(tooMany);
    expect(await second.login(password, ip)).toEqual(tooMany);
  });

  it("drops the expired entries of all IPs when an attempt arrives", async () => {
    for (let i = 1; i <= 50; i++) await fail(1, `192.0.2.${i}`);
    await fail(5);
    expect(stored()?.size).toBe(51);

    vi.advanceTimersByTime(window);
    await fail(1, otherIp);

    expect([...stored()!.keys()]).toEqual([otherIp]);
  });

  it("keeps the entries that have not expired", async () => {
    await fail(5);
    vi.advanceTimersByTime(window - 1);

    await fail(1, otherIp);

    expect([...stored()!.keys()]).toEqual([ip, otherIp]);
  });

  it("uses no timer", async () => {
    await fail(5);
    await login(password, ip);
    await login(password, otherIp);

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the log", () => {
  const lines = () =>
    vi.mocked(process.stdout.write).mock.calls.map(([line]) => String(line));

  it("records failed and blocked attempts without password, hash or IP", async () => {
    const errors = vi.spyOn(process.stderr, "write");

    await fail(5);
    await login(password, ip);

    expect(lines().map((line) => JSON.parse(line).msg)).toEqual([
      ...Array(5).fill("Failed sign-in attempt"),
      "Blocked sign-in attempt",
    ]);
    const output = lines().join("");
    for (const secret of [password, wrong, passwordHash, "argon2", ip]) {
      expect(output).not.toContain(secret);
    }
    expect(errors).not.toHaveBeenCalled();
  });

  it("holds nothing of an attempt that ends in an error", async () => {
    verify.mockRejectedValue(new Error(`${password} ${passwordHash} ${ip}`));
    const writes = [
      vi.spyOn(process.stderr, "write"),
      ...(["log", "info", "warn", "error", "debug"] as const).map((method) =>
        vi.spyOn(console, method),
      ),
    ];

    await expect(login(password, ip)).rejects.toThrow();

    for (const write of [...writes, process.stdout.write]) {
      expect(write).not.toHaveBeenCalled();
    }
  });
});
