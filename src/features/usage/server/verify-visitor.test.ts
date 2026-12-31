import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dummyTurnstileToken as token,
  fakeTurnstileEnv,
  testTurnstileEnv,
} from "../../../../tests/support/turnstile-env";

// `fetch` is replaced in every test: none calls Cloudflare.

const { TURNSTILE_SECRET_KEY: secret } = fakeTurnstileEnv;
const fetchMock = vi.fn<typeof fetch>();
let output = "";

/** Loaded anew, as the configuration and the test-secret warning are cached. */
const load = async () => (await import("./verify-visitor")).verifyVisitor;

const reply = (body: unknown, status = 200) =>
  fetchMock.mockImplementation(async () =>
    typeof body === "string"
      ? new Response(body, { status })
      : Response.json(body, { status }),
  );

const lines = () =>
  output
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

// The levels of pino.
const warning = 40;
const error = 50;

const refusal = {
  ok: false,
  error: {
    code: "BOT_CHECK_FAILED",
    message: "We couldn't verify your request. Reload the page and try again.",
  },
};

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("TURNSTILE_SECRET_KEY", secret);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  reply({ success: true });
  output = "";
  const capture = (chunk: unknown) => {
    output += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(capture);
  vi.spyOn(process.stderr, "write").mockImplementation(capture);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the call to siteverify", () => {
  it("passes on success", async () => {
    const verifyVisitor = await load();

    expect(await verifyVisitor(token)).toEqual({ ok: true, value: undefined });
    expect(lines()).toEqual([]);
  });

  it("holds the secret and the token, and nothing else", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const verifyVisitor = await load();

    await verifyVisitor(token);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    );
    expect(init).toEqual({
      method: "POST",
      body: expect.any(URLSearchParams),
      cache: "no-store",
      signal: timeout.mock.results[0].value,
    });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(5000);
    // So no remoteip and no idempotency_key.
    expect([...(init!.body as URLSearchParams)]).toEqual([
      ["secret", secret],
      ["response", token],
    ]);
  });

  it("is made each time, also for the same token", async () => {
    const verifyVisitor = await load();

    await verifyVisitor(token);
    reply({ success: false, "error-codes": ["timeout-or-duplicate"] });

    expect(await verifyVisitor(token)).toEqual(refusal);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("is made for a token of 2,048 characters", async () => {
    const verifyVisitor = await load();

    expect(await verifyVisitor("a".repeat(2048))).toMatchObject({ ok: true });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ["no token", undefined],
    ["an empty token", ""],
    ["a token of 2,049 characters", "a".repeat(2049)],
  ])("is not made for %s", async (_, value) => {
    const verifyVisitor = await load();

    expect(await verifyVisitor(value)).toEqual(refusal);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lines()).toEqual([expect.objectContaining({ level: warning })]);
  });
});

describe("a refused token", () => {
  it.each([
    "missing-input-response",
    "invalid-input-response",
    "timeout-or-duplicate",
  ])("is logged as a warning: %s", async (code) => {
    reply({ success: false, "error-codes": [code] });
    const verifyVisitor = await load();

    expect(await verifyVisitor(token)).toEqual(refusal);
    expect(lines()).toEqual([
      expect.objectContaining({ level: warning, errorCodes: [code] }),
    ]);
  });

  it("is a warning also with an error status", async () => {
    reply({ success: false, "error-codes": ["invalid-input-response"] }, 400);
    const verifyVisitor = await load();

    expect(await verifyVisitor(token)).toEqual(refusal);
    expect(lines()).toEqual([
      expect.objectContaining({ level: warning, status: 400 }),
    ]);
  });
});

describe("a fault", () => {
  it.each<[string, unknown, number]>([
    [
      "a wrong secret",
      { success: false, "error-codes": ["invalid-input-secret"] },
      200,
    ],
    [
      "a fault of Cloudflare",
      { success: false, "error-codes": ["internal-error"] },
      500,
    ],
    [
      "a wrong secret beside a refused token",
      {
        success: false,
        "error-codes": ["invalid-input-response", "invalid-input-secret"],
      },
      200,
    ],
    ["a refusal without a code", { success: false }, 200],
    ["success with an error status", { success: true }, 500],
    ["success that is text", { success: "true" }, 200],
    ["a reply without success", {}, 200],
    ["a reply that is null", null, 200],
    ["a reply that is no JSON", "<html>", 200],
    ["an error page", "Bad gateway", 502],
  ])("refuses and is logged as an error: %s", async (_, body, status) => {
    reply(body, status);
    const verifyVisitor = await load();

    expect(await verifyVisitor(token)).toEqual(refusal);
    expect(lines()).toEqual([expect.objectContaining({ level: error, status })]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("refuses after a network error, without a second call", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const verifyVisitor = await load();

    expect(await verifyVisitor(token)).toEqual(refusal);
    expect(lines()).toEqual([expect.objectContaining({ level: error })]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ["no reply", false],
    ["a reply whose body never ends", true],
  ])("refuses when the time is up: %s", async (_, sendHeaders) => {
    vi.unstubAllGlobals();
    const realFetch = globalThis.fetch;
    const server = createServer((_request, response) => {
      if (!sendHeaders) return;
      response.writeHead(200, { "content-type": "application/json" });
      response.write('{"success":');
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    // The same call, to a server here.
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
      realFetch(`http://127.0.0.1:${port}`, init),
    );
    // A shorter limit than the 5 seconds that are asked for.
    const shortLimit = AbortSignal.timeout(200);
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(shortLimit);

    try {
      const verifyVisitor = await load();

      expect(await verifyVisitor(token)).toEqual(refusal);
      expect(timeout).toHaveBeenCalledExactlyOnceWith(5000);
      expect(lines()).toEqual([
        expect.objectContaining({
          level: error,
          err: expect.objectContaining({ name: "TimeoutError" }),
        }),
      ]);
    } finally {
      vi.stubGlobal("fetch", fetchMock);
      server.closeAllConnections();
      server.close();
    }
  });
});

describe("the log", () => {
  it("holds neither the secret nor the token", async () => {
    const verifyVisitor = await load();
    // Errors and replies that quote both.
    const quote = `${secret} ${token}`;

    fetchMock.mockRejectedValueOnce(new Error(quote));
    await verifyVisitor(token);
    reply(quote);
    await verifyVisitor(token);
    reply({ success: false, "error-codes": [quote] });
    await verifyVisitor(token);
    await verifyVisitor(`${token}${"a".repeat(2048)}`);

    expect(lines()).toHaveLength(4);
    expect(output).not.toContain(secret);
    expect(output).not.toContain(token);
  });
});

describe("a test secret", () => {
  const isAboutTheSecret = (line: { msg: string }) =>
    line.msg.includes("test secret");

  it.each(["1", "2", "3"])(
    "is warned about once: %sx",
    async (kind) => {
      vi.stubEnv(
        "TURNSTILE_SECRET_KEY",
        testTurnstileEnv.TURNSTILE_SECRET_KEY.replace("1", kind),
      );
      const verifyVisitor = await load();

      await verifyVisitor(token);
      await verifyVisitor(token);

      expect(lines().filter(isAboutTheSecret)).toEqual([
        expect.objectContaining({ level: warning }),
      ]);
      expect(output).not.toContain("0000000000");
    },
  );

  it("is not reported for another secret", async () => {
    const verifyVisitor = await load();

    await verifyVisitor(token);

    expect(lines()).toEqual([]);
  });
});

describe("the secret", () => {
  it.each(["off", "false", "0", "disabled"])(
    "does not turn the check off with %j",
    async (value) => {
      vi.stubEnv("TURNSTILE_SECRET_KEY", value);
      reply({ success: false, "error-codes": ["invalid-input-secret"] });
      const verifyVisitor = await load();

      expect(await verifyVisitor(token)).toEqual(refusal);
      expect(await verifyVisitor(undefined)).toEqual(refusal);
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );
});
