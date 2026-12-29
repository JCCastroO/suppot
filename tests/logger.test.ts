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

  it.each<[string, (error: Error) => void]>([
    ["under err", (e) => logger.error({ err: e })],
    ["under error", (e) => logger.warn({ error: e })],
    ["under another key", (e) => logger.info({ failure: e }, "x")],
    ["as the only argument", (e) => logger.error(e)],
    ["before a message", (e) => logger.error(e, "x")],
    ["nested in an object", (e) => logger.error({ ctx: { err: e } })],
    ["in an array", (e) => logger.error({ errors: [e] })],
    ["in an array of objects", (e) => logger.error({ results: [{ reason: e }] })],
    ["returned by toJSON", (e) => logger.error({ a: { toJSON: () => ({ e }) } })],
    [
      "as a format argument",
      // @ts-expect-error: the logger takes no format arguments.
      (e) => logger.error("x %o", { e }),
    ],
    [
      "as a second argument",
      // @ts-expect-error: the message must be a string.
      (e) => logger.error({}, e),
    ],
  ])("never logs the message, query or parameters: %s", (_, log) => {
    log(queryError());

    expect(output).not.toContain("refund");
    expect(lines()).toHaveLength(1);
  });

  it("keeps the safe fields of a nested error", () => {
    logger.error({ results: [{ reason: queryError() }] });

    expect(lines()[0]).toMatchObject({
      results: [{ reason: { name: "Error", cause: { code: "22P02" } } }],
    });
  });

  it.each(["child", "setBindings", "bindings"])(
    "does not expose %s, which would skip the sanitising",
    (method) => {
      expect(logger).not.toHaveProperty(method);
    },
  );

  it("cuts off what is nested too deeply", () => {
    let value: object = { error: queryError(), text: question };
    for (let depth = 0; depth < 20; depth++) value = { value };

    logger.error(value);

    expect(output).not.toContain("refund");
    expect(output).toContain("[Truncated]");
  });

  it("marks a cycle, but repeats a value that is only shared", () => {
    const shared = { id: "a" };
    const fields: Record<string, unknown> = { first: shared, second: shared };
    fields.self = fields;

    logger.info(fields);

    expect(lines()[0]).toMatchObject({
      first: { id: "a" },
      second: { id: "a" },
      self: "[Circular]",
    });
  });

  it("keeps values that are not errors", () => {
    const at = new Date("2026-01-02T03:04:05.000Z");

    logger.info({ at, ids: [1, 2], none: null });

    expect(lines()[0]).toMatchObject({
      at: "2026-01-02T03:04:05.000Z",
      ids: [1, 2],
      none: null,
    });
  });

  it("survives a property that cannot be read", () => {
    const fields = {
      get broken(): string {
        throw new Error(question);
      },
    };

    expect(() => logger.info({ fields })).not.toThrow();
    expect(output).not.toContain("refund");
  });

  it("keeps the code of a Result error, but not its message", () => {
    logger.warn({ error: { code: "NOT_FOUND", message: question } });

    expect(output).not.toContain("refund");
    expect(lines()[0].error).toMatchObject({ code: "NOT_FOUND" });
  });

  it("logs only the type of a thrown string", () => {
    logger.error({ err: question });

    expect(output).not.toContain("refund");
    expect(lines()[0].err).toEqual({ name: "NonError", type: "string" });
  });

  it("keeps the server request id over one in the fields", () => {
    runWithRequestId("request-1", () => logger.info({ requestId: "mine" }));

    expect(lines()[0].requestId).toBe("request-1");
    expect(output).not.toContain("mine");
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

  it("drops the stack when the message was emptied after it was captured", () => {
    const error = new Error(`one\n    at ${question} (a.js:1:1)`);
    void error.stack;
    error.message = "";

    logger.error({ err: error });

    expect(output).not.toContain("refund");
  });

  it.each([null, undefined, 42])("copes with a stack that is %s", (stack) => {
    const error = Object.assign(new Error("x"), { stack });

    logger.error({ err: error });

    expect(lines()[0].err).toMatchObject({ name: "Error", stack: [] });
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
