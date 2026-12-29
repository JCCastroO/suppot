import { notFound } from "next/navigation";
import { connection } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { errorResponse } from "@/shared/lib/errors";
import { logger } from "@/shared/lib/logger";
import { route } from "@/shared/lib/route";

// Outside a request, the real connection() throws.
vi.mock("next/server", () => ({ connection: vi.fn() }));

const request = () => new Request("http://localhost/api/examples");

let output: string;

beforeEach(() => {
  output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
});

afterEach(() => vi.restoreAllMocks());

const logLines = () =>
  output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { requestId: string; msg: string });

describe("route", () => {
  it("passes the arguments through and returns the response", async () => {
    const handler = route(async (_: Request, context: { id: string }) =>
      Response.json(context),
    );

    const response = await handler(request(), { id: "a" });

    expect(await response.json()).toEqual({ id: "a" });
  });

  it("waits for a request before running the handler", async () => {
    const calls: string[] = [];
    vi.mocked(connection).mockImplementationOnce(async () => {
      calls.push("connection");
    });

    await route(async () => {
      calls.push("handler");
      return new Response();
    })();

    expect(calls).toEqual(["connection", "handler"]);
  });

  it("uses one server-generated id in the body and every log line", async () => {
    const handler = route<[Request]>(async () => {
      logger.info("first");
      await Promise.resolve();
      logger.info("second");
      return errorResponse({ code: "NOT_FOUND", message: "No example." });
    });
    const fromClient = new Request("http://localhost/api/examples", {
      headers: { "x-request-id": "chosen-by-client" },
    });

    const response = await handler(fromClient);

    const { error } = await response.json();
    expect(error.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(logLines().map((line) => line.requestId)).toEqual([
      error.requestId,
      error.requestId,
    ]);
  });

  it("gives each request its own id", async () => {
    const handler = route(async () =>
      errorResponse({ code: "NOT_FOUND", message: "No example." }),
    );

    const ids = await Promise.all(
      [handler(), handler()].map(async (response) => {
        const body = await (await response).json();
        return body.error.requestId as string;
      }),
    );

    expect(new Set(ids).size).toBe(2);
  });

  it("answers an unknown error with a generic 500 and logs it safely", async () => {
    const handler = route(async () => {
      throw new Error("Why was Maria charged twice?");
    });

    const response = await handler();

    const body = await response.text();
    expect(response.status).toBe(500);
    expect(JSON.parse(body).error.code).toBe("INTERNAL_ERROR");
    expect(body + output).not.toContain("Maria");
    expect(logLines()).toMatchObject([
      { msg: "Unhandled error", requestId: JSON.parse(body).error.requestId },
    ]);
  });

  it("still answers with a JSON 500 when the error has no stack", async () => {
    const handler = route(async () => {
      throw Object.assign(new Error("x"), { stack: null });
    });

    const response = await handler();

    expect((await response.json()).error.code).toBe("INTERNAL_ERROR");
  });

  it("rethrows the errors Next.js uses for control flow", async () => {
    const handler = route(async () => notFound());

    await expect(handler()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(output).toBe("");
  });
});
