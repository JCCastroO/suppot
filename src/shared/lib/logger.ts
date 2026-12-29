import "server-only";
import { types } from "node:util";
import pino from "pino";

import { ConfigError } from "@/shared/config";

import { getRequestId } from "./request-context";

// Error messages and properties can quote customer questions, document text or
// secrets: a database error carries its query parameters. So everything logged
// is copied first, and an error in it is replaced by an allow-list of fields.

// Names and codes such as "TypeError", "23505" or "ECONNREFUSED", not sentences.
const identifier = /^[\w.-]{1,64}$/;
const stackFrame = /^ {4}at (?:.*:\d+:\d+\)?|.*\((?:<anonymous>|native|index \d+)\))$/;
const maxDepth = 8;

// The stack starts with the message, which may span lines that imitate frames.
// Keep only the frames that follow it. A message shortened to its own first
// lines after the stack was captured cannot be told apart from those frames.
function stackFrames({ stack, message }: Error): string[] {
  if (typeof stack !== "string" || typeof message !== "string") return [];
  // An emptied message: the first line still holds the old one.
  if (message === "" && /: ./.test(stack.split("\n", 1)[0])) return [];

  const start = stack.indexOf(message);
  // The message changed after the stack was captured: its end is unknown.
  if (start === -1) return [];

  const [, ...lines] = stack.slice(start + message.length).split("\n");
  const end = lines.findIndex((line) => !stackFrame.test(line));

  return lines.slice(0, end === -1 ? lines.length : end);
}

/** The value, if it looks like a name or code rather than free text. */
export function asIdentifier(value: unknown): string | undefined {
  const text = typeof value === "number" ? String(value) : value;

  return typeof text === "string" && identifier.test(text) ? text : undefined;
}

const isError = (value: unknown): value is Error =>
  value instanceof Error || types.isNativeError(value);

/** `ancestors` holds the objects being copied, to find cycles. */
function sanitise(value: unknown, depth: number, ancestors: Set<object>): unknown {
  if (typeof value === "function") return undefined;
  if (typeof value !== "object" || value === null) return value;
  if (ancestors.has(value)) return "[Circular]";
  if (depth > maxDepth) return "[Truncated]";

  ancestors.add(value);
  const next = (child: unknown) => sanitise(child, depth + 1, ancestors);
  const field = (key: string, child: unknown) =>
    key === "err" || key === "error"
      ? errorField(child, depth + 1, ancestors)
      : next(child);

  try {
    if (isError(value)) return serializeError(value, depth, ancestors);
    if (Array.isArray(value)) return value.map(next);

    const { toJSON } = value as { toJSON?: unknown };
    if (typeof toJSON === "function") return next(toJSON.call(value));

    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, field(key, child)]),
    );
  } catch {
    // Logging must not throw, for example on a getter that does.
    return "[Unreadable]";
  } finally {
    ancestors.delete(value);
  }
}

function serializeError(
  error: Error,
  depth: number,
  ancestors: Set<object>,
): object {
  const { cause } = error;

  return {
    name: asIdentifier(error.name),
    code: asIdentifier((error as { code?: unknown }).code),
    stack: stackFrames(error),
    ...(error instanceof ConfigError && { variables: error.variables }),
    ...(cause !== undefined && {
      cause: errorField(cause, depth + 1, ancestors),
    }),
  };
}

// What is logged as an error may not be one: a thrown string, or the error of a
// Result, whose code is worth keeping.
function errorField(
  value: unknown,
  depth: number,
  ancestors: Set<object>,
): unknown {
  if (value === undefined || value === null) return value;
  if (isError(value)) return sanitise(value, depth, ancestors);

  return {
    name: "NonError",
    type: typeof value,
    code: asIdentifier((value as { code?: unknown }).code),
  };
}

const base = pino({}, process.stdout);

type LogMethod = (fields: object | string, message?: string) => void;

// pino itself is not exported: child bindings and format arguments would reach
// the output without passing through sanitise.
function logAt(level: "info" | "warn" | "error"): LogMethod {
  return (fields, message) => {
    const text = typeof fields === "string" ? fields : message;
    const data =
      typeof fields === "string"
        ? {}
        : sanitise(isError(fields) ? { err: fields } : fields, 0, new Set());
    const requestId = getRequestId();

    base[level](
      // Spread last, so that the server's request id wins.
      { ...(data as object), ...(requestId && { requestId }) },
      typeof text === "string" ? text : undefined,
    );
  };
}

export const logger = {
  info: logAt("info"),
  warn: logAt("warn"),
  error: logAt("error"),
};
