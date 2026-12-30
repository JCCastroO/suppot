import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logOut, signIn } from "./actions";

const { cookies, headers, login, logout, requireAdmin } = vi.hoisted(() => ({
  cookies: vi.fn(),
  headers: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  requireAdmin: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies, headers }));
// Each has its own tests.
vi.mock("./login", () => ({ login, logout }));
vi.mock("./session", () => ({ requireAdmin }));

const redirectTo = (path: string) =>
  expect.objectContaining({
    digest: expect.stringContaining(`NEXT_REDIRECT;replace;${path};`),
  });

const form = (password?: string) => {
  const data = new FormData();
  if (password !== undefined) data.set("password", password);
  return data;
};

const signedIn = { ok: true, value: undefined };
const failure = (code: string) => ({
  ok: false,
  error: { code, message: "internal wording" },
});

let logged: string[];

beforeEach(() => {
  vi.resetAllMocks();
  headers.mockResolvedValue(
    new Headers({ "x-forwarded-for": "198.51.100.1, 203.0.113.7" }),
  );
  logged = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    logged.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("signIn", () => {
  it("takes the IP from the request headers and opens the documents", async () => {
    login.mockResolvedValue(signedIn);

    await expect(signIn(undefined, form("the password"))).rejects.toEqual(
      redirectTo("/admin/documents"),
    );
    expect(login).toHaveBeenCalledExactlyOnceWith(
      "the password",
      "203.0.113.7",
    );
  });

  it.each(["INVALID_CREDENTIALS", "TOO_MANY_ATTEMPTS"])(
    "returns only the code %s",
    async (code) => {
      login.mockResolvedValue(failure(code));

      expect(await signIn(undefined, form("wrong"))).toBe(code);
    },
  );

  it("reads a missing password as an empty one", async () => {
    login.mockResolvedValue(failure("INVALID_CREDENTIALS"));

    await signIn(undefined, form());

    expect(login).toHaveBeenCalledWith("", "203.0.113.7");
  });

  it("returns no detail of an unexpected failure and logs it with a request id", async () => {
    login.mockRejectedValue(new TypeError("secret internal detail"));

    expect(await signIn(undefined, form("the password"))).toBe("UNEXPECTED");

    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0])).toMatchObject({
      msg: "Sign-in failed",
      err: { name: "TypeError" },
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(logged[0]).not.toContain("secret internal detail");
    expect(logged[0]).not.toContain("the password");
  });
});

describe("logOut", () => {
  it("checks the session first, ends it and returns to the login page", async () => {
    requireAdmin.mockResolvedValue({ ok: true, value: { expiresAt: 1 } });

    await expect(logOut()).rejects.toEqual(redirectTo("/admin/login"));

    expect(logout).toHaveBeenCalledOnce();
    expect(requireAdmin).toHaveBeenCalledBefore(logout);
  });

  it("only redirects without a session", async () => {
    requireAdmin.mockResolvedValue(failure("UNAUTHENTICATED"));

    await expect(logOut()).rejects.toEqual(redirectTo("/admin/login"));

    expect(logout).not.toHaveBeenCalled();
  });

  it("logs an unexpected failure with a request id", async () => {
    const error = new TypeError("secret internal detail");
    requireAdmin.mockRejectedValue(error);

    await expect(logOut()).rejects.toBe(error);

    expect(JSON.parse(logged[0])).toMatchObject({
      msg: "Sign-out failed",
      requestId: expect.any(String),
    });
    expect(logged[0]).not.toContain("secret internal detail");
  });
});
