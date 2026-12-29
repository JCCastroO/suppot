import "server-only";
import pino from "pino";

import { ConfigError } from "@/shared/config";

import { getRequestId } from "./request-context";

// Error messages and properties can quote customer questions, document text or
// secrets: a database error carries its query parameters. So an error is logged
// through this allow-list, never as it is.

// Names and codes such as "TypeError", "23505" or "ECONNREFUSED", not sentences.
const identifier = /^[\w.-]{1,64}$/;
const stackFrame = /^ {4}at (?:.*:\d+:\d+\)?|.*\((?:<anonymous>|native|index \d+)\))$/;
const maxCauses = 5;

// The stack starts with the message, which may span lines that imitate frames.
// Keep only the frames that follow it.
function stackFrames(error: Error): string[] {
  const { stack = "", message } = error;
  const start = stack.indexOf(message);
  // The message changed after the stack was captured: its end is unknown.
  if (start === -1) return [];

  const [, ...lines] = stack.slice(start + message.length).split("\n");
  const end = lines.findIndex((line) => !stackFrame.test(line));

  return lines.slice(0, end === -1 ? lines.length : end);
}

function safe(value: unknown): string | undefined {
  const text = typeof value === "number" ? String(value) : value;

  return typeof text === "string" && identifier.test(text) ? text : undefined;
}

function serializeError(error: unknown, depth = 0): object {
  if (!(error instanceof Error)) {
    return { name: "NonError", type: typeof error };
  }

  const { cause } = error;

  return {
    name: safe(error.name),
    code: safe((error as { code?: unknown }).code),
    stack: stackFrames(error),
    ...(error instanceof ConfigError && { variables: error.variables }),
    ...(cause !== undefined &&
      depth < maxCauses && { cause: serializeError(cause, depth + 1) }),
  };
}

const isErrorKey = (key: string) => key === "err" || key === "error";

export const logger = pino(
  {
    mixin: () => {
      const requestId = getRequestId();

      return requestId ? { requestId } : {};
    },
    formatters: {
      log: (fields) =>
        Object.fromEntries(
          Object.entries(fields).map(([key, value]) => [
            key,
            isErrorKey(key) || value instanceof Error
              ? serializeError(value)
              : value,
          ]),
        ),
    },
    hooks: {
      logMethod(args, method) {
        const list: unknown[] = [...args];
        const [first, message] = list;
        // Without a message, pino would use the error's message as one.
        if (
          message === undefined &&
          typeof first === "object" &&
          first !== null &&
          (first instanceof Error || "err" in first)
        ) {
          list[1] = "Error";
        }
        // Errors passed for interpolation skip the formatter above.
        const safeList = list.map((arg, index) =>
          index > 0 && arg instanceof Error ? serializeError(arg) : arg,
        );

        method.apply(this, safeList as Parameters<typeof method>);
      },
    },
  },
  process.stdout,
);
