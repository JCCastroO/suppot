import { connection } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adminRoute } from "../index";

const { requireAdmin } = vi.hoisted(() => ({ requireAdmin: vi.fn() }));

// The session has its own tests.
vi.mock("./session", () => ({ requireAdmin }));
// Outside a request, the real connection() throws.
vi.mock("next/server", () => ({ connection: vi.fn() }));

const safeMethods = ["GET", "HEAD", "OPTIONS"];
const stateChanging = ["POST", "PUT", "PATCH", "DELETE"];
const everyMethod = [...safeMethods, ...stateChanging];

const host = "admin.example.com";
const origin = `https://${host}`;

// The URL holds the server's internal address, which must not be compared.
const request = (method: string, headers: Record<string, string> = {}) =>
  new Request("http://0.0.0.0:3000/api/examples", {
    method,
    headers: { host, ...headers },
  });

const handler = vi.fn(
  async (_request: Request, context: { params: Promise<{ id: string }> }) =>
    Response.json(await context.params),
);
const guarded = adminRoute(handler);

const context = { params: Promise.resolve({ id: "a" }) };

const call = (method: string, headers?: Record<string, string>) =>
  guarded(request(method, headers), context);

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  const body = await response.text();
  expect(JSON.parse(body)).toEqual({
    error: {
      code,
      message: expect.any(String),
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    },
  });
  expect(body).not.toContain("UNAUTHENTICATED");
  expect(handler).not.toHaveBeenCalled();
}

async function expectHandled(response: Response) {
  expect(response.status).toBe(200);
  expect(handler).toHaveBeenCalledOnce();
}

beforeEach(() => {
  handler.mockClear();
  requireAdmin
    .mockReset()
    .mockResolvedValue({ ok: true, value: { expiresAt: 1 } });
});

afterEach(() => vi.restoreAllMocks());

describe("adminRoute", () => {
  it("passes the request and the route parameters through", async () => {
    const sent = request("GET");

    const response = await guarded(sent, context);

    expect(handler).toHaveBeenCalledExactlyOnceWith(sent, context);
    expect(await response.json()).toEqual({ id: "a" });
  });

  it("waits for a request before it checks the session", async () => {
    vi.mocked(connection).mockClear();

    await call("GET");

    expect(connection).toHaveBeenCalledBefore(requireAdmin);
  });

  it.each([
    ["the handler", () => handler.mockRejectedValueOnce(new Error("Maria"))],
    ["the check", () => requireAdmin.mockRejectedValue(new Error("Maria"))],
  ])("answers an unknown error of %s with a generic 500", async (_w, fail) => {
    let logged = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      logged += String(chunk);
      return true;
    });
    fail();

    const response = await call("GET");

    const body = await response.text();
    expect(response.status).toBe(500);
    expect(JSON.parse(body).error.code).toBe("INTERNAL_ERROR");
    expect(body + logged).not.toContain("Maria");
    expect(JSON.parse(logged)).toMatchObject({
      requestId: JSON.parse(body).error.requestId,
    });
  });
});

describe("without a session", () => {
  beforeEach(() => {
    requireAdmin.mockResolvedValue({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "Sign in to continue." },
    });
  });

  it.each(everyMethod)("answers %s with 401", async (method) => {
    await expectError(await call(method, { origin }), 401, "UNAUTHORIZED");
  });

  it.each(stateChanging)(
    "answers a cross-origin %s with 401, not 403",
    async (method) => {
      const response = await call(method, { origin: "https://evil.example" });

      await expectError(response, 401, "UNAUTHORIZED");
    },
  );
});

describe("with a session", () => {
  it.each(stateChanging)("runs a same-origin %s", async (method) => {
    await expectHandled(await call(method, { origin }));
  });

  it.each(safeMethods)("runs %s without an Origin", async (method) => {
    await expectHandled(await call(method));
  });

  it.each(safeMethods)("runs %s from another origin", async (method) => {
    await expectHandled(
      await call(method, { origin: "https://evil.example" }),
    );
  });

  it.each(stateChanging)("refuses %s without an Origin", async (method) => {
    await expectError(await call(method), 403, "FORBIDDEN");
  });

  it.each(
    stateChanging.flatMap((method) =>
      [
        "null",
        "",
        "not a url",
        host,
        "https://",
        `${origin}, ${origin}`,
        "https://evil.example",
        `https://evil.${host}`,
        `${origin}.evil.example`,
        `${origin}:8443`,
      ].map((sent) => ({ method, sent })),
    ),
  )('refuses $method with the Origin "$sent"', async ({ method, sent }) => {
    await expectError(
      await call(method, { origin: sent }),
      403,
      "FORBIDDEN",
    );
  });

  it("compares the port", async () => {
    const local = { host: "localhost:3000" };

    await expectError(
      await call("POST", { ...local, origin: "http://localhost:3001" }),
      403,
      "FORBIDDEN",
    );
    await expectHandled(
      await call("POST", { ...local, origin: "http://localhost:3000" }),
    );
  });

  it("refuses the origin of the URL when Host differs", async () => {
    const response = await call("POST", { origin: "http://0.0.0.0:3000" });

    await expectError(response, 403, "FORBIDDEN");
  });

  it.each([
    ["the Origin", { origin: "HTTPS://Admin.Example.COM" }],
    ["Host", { host: "Admin.Example.COM", origin }],
    ["X-Forwarded-Host", { "x-forwarded-host": "Admin.EXAMPLE.com", origin }],
  ])("ignores the letter case of %s", async (_where, headers) => {
    await expectHandled(await call("POST", headers));
  });

  it("refuses an empty Host, even for an Origin with no host", async () => {
    const response = await call("POST", { host: "", origin: "localhost:3000" });

    await expectError(response, 403, "FORBIDDEN");
  });
});

describe("Cache-Control", () => {
  const noStore = (response: Response) =>
    expect(response.headers.get("cache-control")).toBe("no-store");

  it.each(everyMethod)("is no-store on a handled %s", async (method) => {
    const response = await call(method, { origin });

    await expectHandled(response);
    noStore(response);
  });

  it("is no-store on a 401", async () => {
    requireAdmin.mockResolvedValue({
      ok: false,
      error: { code: "UNAUTHENTICATED", message: "Sign in to continue." },
    });

    const response = await call("GET");

    expect(response.status).toBe(401);
    noStore(response);
  });

  it("is no-store on a 403", async () => {
    const response = await call("DELETE");

    expect(response.status).toBe(403);
    noStore(response);
  });

  it("is no-store on a 500", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    handler.mockRejectedValueOnce(new Error("broken"));

    const response = await call("GET");

    expect(response.status).toBe(500);
    noStore(response);
  });

  it("replaces the value of the handler, and keeps the rest", async () => {
    handler.mockResolvedValueOnce(
      new Response("made", {
        status: 201,
        headers: { "cache-control": "public, max-age=60", etag: '"a"' },
      }),
    );

    const response = await call("GET");

    expect(response.status).toBe(201);
    expect(response.headers.get("etag")).toBe('"a"');
    expect(await response.text()).toBe("made");
    noStore(response);
  });

  it("is set on a response with immutable headers", async () => {
    handler.mockResolvedValueOnce(Response.redirect(`${origin}/elsewhere`));

    const response = await call("GET");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${origin}/elsewhere`);
    noStore(response);
  });
});

describe("behind a proxy with its own Host", () => {
  const proxied = { host: "10.0.0.4:3000", "x-forwarded-host": host };

  it("runs a request from the public origin", async () => {
    await expectHandled(await call("POST", { ...proxied, origin }));
  });

  it.each([
    "https://evil.example",
    // The internal Host no longer counts.
    "http://10.0.0.4:3000",
  ])("refuses a request from %s", async (other) => {
    const response = await call("POST", { ...proxied, origin: other });

    await expectError(response, 403, "FORBIDDEN");
  });

  it("uses the first value of X-Forwarded-Host only", async () => {
    const headers = {
      ...proxied,
      "x-forwarded-host": ` ${host} , internal.example`,
    };

    await expectError(
      await call("POST", {
        ...headers,
        origin: "https://internal.example",
      }),
      403,
      "FORBIDDEN",
    );
    await expectHandled(await call("POST", { ...headers, origin }));
  });
});
