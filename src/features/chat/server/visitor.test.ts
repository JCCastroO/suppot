import { createHmac } from "node:crypto";
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deriveKey } from "@/shared/lib/derive-key";
import { logger } from "@/shared/lib/logger";

import { fakeAdminEnv } from "../../../../tests/support/admin-env";
import { issueVisitorId, readVisitorId } from "./visitor";

const { cookies, compare } = vi.hoisted(() => ({
  cookies: vi.fn(),
  compare: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies }));

// The real comparison, watched.
vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  compare.mockImplementation(crypto.timingSafeEqual);
  return { ...crypto, timingSafeEqual: compare };
});

const name = "visitor";
const thirtyDays = 30 * 24 * 60 * 60;
const uuid = "3f2b8c1e-9a4d-4e7f-b2a1-6c5d4e3f2a1b";
const alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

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

const sign = (text: string, key: Buffer | string = deriveKey("visitor-cookie")) =>
  createHmac("sha256", key).update(text).digest("base64url");

const signed = (id: string) => `${id}.${sign(id)}`;

async function issuedCookie() {
  const id = await issueVisitorId();
  store.set.mockClear();
  return { id, value: browser! };
}

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", fakeAdminEnv.SESSION_SECRET);
  browser = undefined;
  response = new NextResponse();
  cookies.mockReset().mockResolvedValue(store);
  store.set.mockClear();
  store.delete.mockClear();
  compare.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("issueVisitorId", () => {
  it("sets the cookie to a random UUID and its HMAC-SHA256, only", async () => {
    const id = await issueVisitorId();

    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(store.set).toHaveBeenCalledOnce();
    expect(browser).toBe(signed(id));
    expect(browser!.split(".")[1]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // As the browser receives it.
    expect(setCookie().split("; ")[0]).toBe(`${name}=${signed(id)}`);
  });

  it("gives a new id each time", async () => {
    expect(await issueVisitorId()).not.toBe(await issueVisitorId());
  });

  it.each(["HttpOnly", "SameSite=lax", "Path=/", `Max-Age=${thirtyDays}`])(
    "has %s",
    async (attribute) => {
      await issueVisitorId();

      expect(attributes()).toContain(attribute);
    },
  );

  it("is Secure in production", async () => {
    vi.stubEnv("NODE_ENV", "production");

    await issueVisitorId();

    expect(attributes()).toContain("Secure");
  });

  it("is not Secure in development, which has no HTTPS", async () => {
    vi.stubEnv("NODE_ENV", "development");

    await issueVisitorId();

    expect(attributes()).not.toContain("Secure");
  });
});

describe("readVisitorId", () => {
  it("returns the id of a valid cookie, every time", async () => {
    const { id } = await issuedCookie();

    expect(await readVisitorId()).toBe(id);
    expect(await readVisitorId()).toBe(id);
  });

  it("never writes the cookie, so use does not renew it", async () => {
    const { value } = await issuedCookie();

    for (const sent of [value, undefined, "nonsense", `${value}x`]) {
      browser = sent;
      await readVisitorId();
    }

    expect(store.set).not.toHaveBeenCalled();
    expect(store.delete).not.toHaveBeenCalled();
  });

  it("finds no visitor without a cookie", async () => {
    expect(await readVisitorId()).toBeUndefined();
  });

  const valid = () => signed(uuid);

  it.each([
    ["an empty value", () => ""],
    ["a random string", () => "nonsense"],
    ["an id alone", () => uuid],
    ["an id and a dot", () => `${uuid}.`],
    ["a signature alone", () => `.${sign(uuid)}`],
    ["a short signature", () => valid().slice(0, -1)],
    ["a long signature", () => `${valid()}A`],
    ["a padded signature", () => `${valid()}=`],
    ["a third part", () => `${valid()}.x`],
    ["a space before it", () => ` ${valid()}`],
    ["a line break after it", () => `${valid()}\n`],
    ["a character outside ASCII", () => `${valid().slice(0, -1)}é`],
    ["a signed text that is not a UUID", () => signed("admin")],
    ["a signed upper case UUID", () => signed(uuid.toUpperCase())],
    ["a changed id", () => `4${valid().slice(1)}`],
    [
      "another id's signature",
      () => `${uuid}.${sign("00000000-0000-4000-8000-000000000000")}`,
    ],
    [
      "a signature with another secret",
      () => `${uuid}.${sign(uuid, fakeAdminEnv.SESSION_SECRET)}`,
    ],
    [
      "a signature with the key of another purpose",
      () => `${uuid}.${sign(uuid, deriveKey("ip-hash"))}`,
    ],
  ])("finds no visitor, without an error, in %s", async (_what, value) => {
    browser = value();

    expect(await readVisitorId()).toBeUndefined();
  });

  it("refuses a changed last character that decodes to the same bytes", async () => {
    const value = signed(uuid);
    // 43 characters hold 258 bits, so the last one has 2 that mean nothing.
    const last = alphabet[alphabet.indexOf(value.at(-1)!) ^ 1];
    const changed = value.slice(0, -1) + last;
    const bytes = (cookie: string) =>
      Buffer.from(cookie.split(".")[1], "base64url");
    expect(changed).not.toBe(value);
    expect(bytes(changed)).toEqual(bytes(value));
    browser = changed;

    expect(await readVisitorId()).toBeUndefined();
  });

  it("compares the signature text in constant time", async () => {
    browser = signed(uuid);

    await readVisitorId();

    expect(compare).toHaveBeenCalledExactlyOnceWith(
      Buffer.from(sign(uuid)),
      Buffer.from(sign(uuid)),
    );
  });

  it("checks the format before it compares", async () => {
    browser = `${uuid}.short`;

    await readVisitorId();

    expect(compare).not.toHaveBeenCalled();
  });

  it("gives a new id in place of a refused cookie", async () => {
    browser = `${uuid}.${"A".repeat(43)}`;
    expect(await readVisitorId()).toBeUndefined();

    const id = await issueVisitorId();

    expect(id).not.toBe(uuid);
    expect(await readVisitorId()).toBe(id);
  });
});

it("never logs the id or the cookie", async () => {
  const writes = [
    vi.spyOn(process.stdout, "write"),
    vi.spyOn(process.stderr, "write"),
    ...(["log", "info", "warn", "error", "debug", "trace"] as const).map(
      (method) => vi.spyOn(console, method),
    ),
    ...(["info", "warn", "error"] as const).map((method) =>
      vi.spyOn(logger, method),
    ),
  ];

  const { value } = await issuedCookie();
  for (const sent of [value, `${value}x`, `${uuid}.${"A".repeat(43)}`]) {
    browser = sent;
    await readVisitorId();
  }

  for (const write of writes) expect(write).not.toHaveBeenCalled();
});
