import { sealData, unsealData } from "iron-session";
import { NextResponse } from "next/server";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";

import type { Result } from "@/shared/lib/result";

import { fakeAdminEnv } from "../../../../tests/support/admin-env";
import * as access from "../index";
import { createSession, destroySession, requireAdmin } from "./session";

const { cookies, io, unseal } = vi.hoisted(() => ({
  cookies: vi.fn(),
  io: vi.fn(),
  unseal: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies }));
vi.mock("next/cache", () => ({ io }));

// The real library, so that one test can make it fail.
vi.mock("iron-session", async (importOriginal) => {
  const library = await importOriginal<typeof import("iron-session")>();
  unseal.mockImplementation(library.unsealData);
  return { ...library, unsealData: unseal };
});

const name = "admin_session";
const secret = fakeAdminEnv.SESSION_SECRET;
const otherSecret = "another-fake-secret-for-tests-only";
const signIn = Date.parse("2027-01-01T08:00:00Z");
const eightHours = 8 * 60 * 60 * 1000;

const signedOut = {
  ok: false,
  error: { code: "UNAUTHENTICATED", message: "Sign in to continue." },
};

// The browser's cookie, and the response, which Next.js itself serialises.
let browser: string | undefined;
let response: NextResponse;

const store = {
  get: vi.fn((key: string) =>
    key === name && browser !== undefined
      ? { name, value: browser }
      : undefined,
  ),
  set: vi.fn((key: string, value: string, options: object) => {
    response.cookies.set(key, value, options);
    browser = value;
  }),
  delete: vi.fn(),
};

const setCookie = () => response.headers.get("set-cookie") ?? "";
const attributes = () => setCookie().split("; ").slice(1);

async function signedInCookie(): Promise<string> {
  await createSession();
  store.set.mockClear();
  return browser!;
}

const seal = (content: object, password = secret) =>
  sealData(content, { password, ttl: eightHours / 1000 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(signIn);
  vi.stubEnv("SESSION_SECRET", secret);
  browser = undefined;
  response = new NextResponse();
  cookies.mockReset().mockResolvedValue(store);
  io.mockReset().mockResolvedValue(undefined);
  store.set.mockClear();
  store.delete.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the public API of the feature", () => {
  it("offers no way to create or destroy a session directly", () => {
    expect(Object.keys(access).sort()).toEqual([
      "LoginForm",
      "LogoutButton",
      "adminRoute",
      "hashPassword",
      "login",
      "logout",
      "requireAdmin",
    ]);
  });

  it("returns a Result with an AdminSession", () => {
    expectTypeOf(access.requireAdmin).returns.resolves.toEqualTypeOf<
      Result<access.AdminSession, "UNAUTHENTICATED">
    >();
  });
});

describe("the session cookie", () => {
  it.each(["HttpOnly", "SameSite=lax", "Path=/", "Max-Age=28800"])(
    "has %s",
    async (attribute) => {
      await createSession();

      expect(attributes()).toContain(attribute);
    },
  );

  it("is Secure in production", async () => {
    vi.stubEnv("NODE_ENV", "production");

    await createSession();

    expect(attributes()).toContain("Secure");
  });

  it("is not Secure in development, which has no HTTPS", async () => {
    vi.stubEnv("NODE_ENV", "development");

    await createSession();

    expect(attributes()).not.toContain("Secure");
  });

  it("is encrypted", async () => {
    const value = await signedInCookie();

    // The sixth part of a seal is its own expiry, which iron-session leaves
    // readable. The content is the fifth.
    expect(value).toMatch(/^Fe26\.2\*/);
    const content = Buffer.from(value.split("*")[4], "base64url");
    expect(content.toString("latin1")).not.toContain("expiresAt");
    expect(value).not.toContain("expiresAt");
    expect(await unsealData(value, { password: otherSecret })).toEqual({});
  });

  it("holds only the expiry time, 8 hours after sign-in", async () => {
    const value = await signedInCookie();

    expect(await unsealData(value, { password: secret })).toEqual({
      expiresAt: signIn + eightHours,
    });
  });

  it("is removed from the browser when the session is destroyed", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await signedInCookie();
    response = new NextResponse();

    await destroySession();

    expect(setCookie().split("; ")[0]).toBe(`${name}=`);
    expect(attributes()).toEqual(
      expect.arrayContaining([
        "Max-Age=0",
        "Path=/",
        "HttpOnly",
        "SameSite=lax",
        "Secure",
      ]),
    );
    expect(await requireAdmin()).toEqual(signedOut);
  });
});

describe("requireAdmin", () => {
  it("returns the session of a signed in admin", async () => {
    await signedInCookie();

    expect(await requireAdmin()).toEqual({
      ok: true,
      value: { expiresAt: signIn + eightHours },
    });
  });

  it("accepts the session just before 8 hours", async () => {
    await signedInCookie();
    vi.setSystemTime(signIn + eightHours - 1);

    expect(await requireAdmin()).toMatchObject({ ok: true });
  });

  it.each([
    ["at 8 hours", 0],
    // The library still opens the seal here: it allows 60 seconds.
    ["1 ms later", 1],
    ["59 seconds later", 59_000],
    ["a day later", 24 * 60 * 60 * 1000],
  ])("rejects a cookie still sent %s", async (_when, after) => {
    await signedInCookie();
    vi.setSystemTime(signIn + eightHours + after);

    expect(await requireAdmin()).toEqual(signedOut);
  });

  it("compares the expiry itself, whatever the age of the seal", async () => {
    browser = await seal({ expiresAt: signIn });

    expect(await requireAdmin()).toEqual(signedOut);
  });

  it("never writes the cookie, so use does not renew the session", async () => {
    await signedInCookie();

    for (const after of [0, eightHours / 2, eightHours - 1, eightHours]) {
      vi.setSystemTime(signIn + after);
      await requireAdmin();
    }
    browser = "nonsense";
    await requireAdmin();

    expect(store.set).not.toHaveBeenCalled();
    expect(store.delete).not.toHaveBeenCalled();
  });

  it("rejects a request with no cookie", async () => {
    expect(await requireAdmin()).toEqual(signedOut);
  });

  it.each([
    ["an empty value", ""],
    ["a random string", "c2Vzc2lvbg-not-a-seal"],
    ["a random string shaped like a seal", "Fe26.2*1*a*b*c*d*e*f~2"],
    ["a version marker alone", "~2"],
  ])("rejects %s", async (_what, value) => {
    browser = value;

    expect(await requireAdmin()).toEqual(signedOut);
  });

  // The seven signed parts of a seal and then its signature, in their order.
  it.each(
    [
      "prefix",
      "password id",
      "encryption salt",
      "initialisation vector",
      "encrypted content",
      "expiry",
      "signature salt",
      "signature",
    ].map((part, index) => ({ part, index })),
  )("rejects a cookie with an edited $part", async ({ part, index }) => {
    const parts = (await signedInCookie()).replace(/~2$/, "").split("*");
    expect(parts).toHaveLength(8);
    const [first] = parts[index];
    // A 9 keeps the expiry a number, and later than the one that was signed.
    const other = part === "expiry" ? "9" : first === "A" ? "B" : "A";
    parts[index] = other + parts[index].slice(1);
    browser = `${parts.join("*")}~2`;

    expect(await requireAdmin()).toEqual(signedOut);
  });

  it.each([
    ["another version", (value: string) => value.replace(/~2$/, "~3")],
    ["no version", (value: string) => value.replace(/~2$/, "")],
    ["text after the version", (value: string) => `${value}x`],
    ["a second version", (value: string) => `${value}~2`],
  ])("rejects a cookie with %s", async (_what, edit) => {
    browser = edit(await signedInCookie());

    expect(await requireAdmin()).toEqual(signedOut);
  });

  it("rejects a cookie sealed with another secret", async () => {
    browser = await seal({ expiresAt: signIn + eightHours }, otherSecret);

    expect(await requireAdmin()).toEqual(signedOut);
  });

  it.each([
    ["nothing", {}],
    ["another name", { userId: "admin" }],
    ["text as the expiry", { expiresAt: String(signIn + eightHours) }],
    ["a fraction as the expiry", { expiresAt: signIn + 0.5 }],
    ["more than the expiry", { expiresAt: signIn + eightHours, role: "a" }],
    ["a list", [signIn + eightHours]],
  ])("rejects a valid seal that holds %s", async (_what, content) => {
    browser = await seal(content);

    expect(await requireAdmin()).toEqual(signedOut);
  });

  it("rejects the cookie when the library throws", async () => {
    await signedInCookie();
    unseal.mockRejectedValueOnce(new Error("broken"));

    expect(await requireAdmin()).toEqual(signedOut);
  });

  it("logs nothing", async () => {
    const writes = [
      vi.spyOn(process.stdout, "write"),
      vi.spyOn(process.stderr, "write"),
      ...(["log", "info", "warn", "error", "debug", "trace"] as const).map(
        (method) => vi.spyOn(console, method),
      ),
    ];
    const value = await signedInCookie();

    await requireAdmin();
    for (const rejected of [`${value}x`, "nonsense~2"]) {
      browser = rejected;
      await requireAdmin();
    }
    browser = await seal({ password: "content" });
    await requireAdmin();
    await destroySession();

    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });
});

describe("prerendering with Cache Components", () => {
  it("calls cookies() and io() before it reads the current time", async () => {
    await signedInCookie();
    const events: string[] = [];
    cookies.mockImplementation(async () => {
      events.push("cookies");
      return store;
    });
    io.mockImplementation(async () => {
      events.push("io");
    });
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => {
      events.push("clock");
      return now;
    });

    await requireAdmin();

    expect(events.slice(0, 2)).toEqual(["cookies", "io"]);
    expect(events).toContain("clock");
  });

  it("lets the error of io() out of requireAdmin", async () => {
    await signedInCookie();
    const interrupted = new Error("prerender interrupted");
    io.mockRejectedValue(interrupted);

    await expect(requireAdmin()).rejects.toBe(interrupted);
  });

  // Next.js stops a prerender by making cookies() throw or never resolve.
  it.each([
    ["requireAdmin", requireAdmin],
    ["createSession", createSession],
    ["destroySession", destroySession],
  ])("lets the error of cookies() out of %s", async (_what, run) => {
    const interrupted = new Error("prerender interrupted");
    cookies.mockRejectedValue(interrupted);

    await expect(run()).rejects.toBe(interrupted);
  });
});

describe("a bad SESSION_SECRET", () => {
  it.each([
    ["missing", ""],
    ["too short", "short"],
  ])("is a configuration error when %s", async (_what, value) => {
    const cookie = await seal({ expiresAt: signIn + eightHours });
    vi.stubEnv("SESSION_SECRET", value);
    // The configuration is cached once read.
    vi.resetModules();
    const session = await import("./session");

    for (const sent of [undefined, cookie, "nonsense"]) {
      browser = sent;
      await expect(session.requireAdmin()).rejects.toMatchObject({
        name: "ConfigError",
        variables: ["SESSION_SECRET"],
      });
    }
    await expect(session.createSession()).rejects.toMatchObject({
      name: "ConfigError",
    });
    expect(store.set).not.toHaveBeenCalled();
  });
});
