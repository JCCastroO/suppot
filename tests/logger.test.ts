import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { parseEnv } from "@/shared/config";
import { logger } from "@/shared/lib/logger";
import { runWithRequestId } from "@/shared/lib/request-context";

const question = "What is the refund policy for Maria?";

let output: string;

beforeEach(() => {
  output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
});

afterEach(() => vi.restoreAllMocks());

const lines = () =>
  output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

// Shaped like Drizzle's query error over a PostgreSQL error.
function queryError(): Error {
  const cause = Object.assign(new Error(`invalid input: ${question}`), {
    code: "22P02",
    detail: question,
  });

  return Object.assign(
    new Error(`Failed query: insert\nparams: ${question}`, { cause }),
    { query: `insert ${question}`, params: [question] },
  );
}

describe("logger", () => {
  it("writes one JSON object per line", () => {
    logger.info({ count: 2 }, "Done");

    expect(lines()).toMatchObject([{ count: 2, msg: "Done" }]);
  });

  it("adds the request id of the current request", async () => {
    await runWithRequestId("request-1", async () => {
      await Promise.resolve();
      logger.info("inside");
    });
    logger.info("outside");

    expect(lines()[0]).toMatchObject({ requestId: "request-1" });
    expect(lines()[1]).not.toHaveProperty("requestId");
  });

  it("logs an error's name, code and stack frames, and those of its cause", () => {
    logger.error({ err: queryError() }, "Failed");

    expect(lines()[0].err).toMatchObject({
      name: "Error",
      stack: expect.arrayContaining([expect.stringContaining("logger.test")]),
      cause: { name: "Error", code: "22P02" },
    });
  });

  it.each([
    ["under err", () => logger.error({ err: queryError() })],
    ["under another key", () => logger.error({ failure: queryError() }, "x")],
    ["as the only argument", () => logger.error(queryError())],
    ["before a message", () => logger.error(queryError(), "x")],
    ["after a message", () => logger.error("x %o", queryError())],
    ["as a thrown string", () => logger.error({ err: question })],
  ])("never logs the message or parameters: %s", (_, log) => {
    log();

    expect(output).not.toContain("refund");
    expect(lines()).toHaveLength(1);
  });

  it("drops message lines that look like stack frames", () => {
    logger.error({ err: new Error(`one\n    at ${question} (a.js:1:1)`) });

    expect(output).not.toContain("refund");
    expect(output).toContain("logger.test");
  });

  it("drops the stack when the message changed after it was captured", () => {
    const error = new Error(`one\n    at ${question} (a.js:1:1)`);
    void error.stack;
    error.message = "replaced";

    logger.error({ err: error });

    expect(output).not.toContain("refund");
    expect(lines()[0].err).toMatchObject({ stack: [] });
  });

  it("ignores text appended to the stack", () => {
    const error = new Error("x");
    error.stack += `\nCaused by: ${question}\n    at ${question} (a.js:1:1)`;

    logger.error({ err: error });

    expect(output).not.toContain("refund");
  });

  it("drops a name or code that is free text", () => {
    const error = Object.assign(new Error("x"), { code: question });
    error.name = question;

    logger.error({ err: error });

    expect(output).not.toContain("refund");
  });

  it("stops at a circular cause", () => {
    const error = new Error("x");
    error.cause = error;

    expect(() => logger.error({ err: error })).not.toThrow();
  });

  it("names the variables of a configuration error", () => {
    try {
      parseEnv(z.object({ EXAMPLE_URL: z.url() }), {});
    } catch (error) {
      logger.error({ err: error }, "Failed");
    }

    expect(lines()[0].err).toMatchObject({
      name: "ConfigError",
      variables: ["EXAMPLE_URL"],
    });
  });
});
