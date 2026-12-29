import "server-only";
import { z } from "zod";

/** Its message and `variables` hold variable names only, never values. */
export class ConfigError extends Error {
  readonly variables: string[];

  constructor(problems: { variable: string; reason: string }[]) {
    const list = problems.map((p) => `${p.variable} is ${p.reason}`);

    super(`Invalid environment: ${list.join(", ")}`);
    this.name = "ConfigError";
    this.variables = problems.map((p) => p.variable);
  }
}

export function parseEnv<T>(
  schema: z.ZodType<T>,
  env: Record<string, string | undefined>,
): T {
  // An empty value counts as unset, so that defaults apply to it.
  const set = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== ""),
  );
  const parsed = schema.safeParse(set);

  if (parsed.success) return parsed.data;

  const variables = new Set(
    parsed.error.issues.map((issue) => String(issue.path[0])),
  );

  // Zod's own messages are dropped, because they may quote the input.
  throw new ConfigError(
    [...variables].map((variable) => ({
      variable,
      reason: set[variable] === undefined ? "missing" : "invalid",
    })),
  );
}

/** A getter for one group of variables: parsed on first use, then cached. */
export function configGroup<T>(schema: z.ZodType<T>): () => T {
  let cached: { value: T } | undefined;

  return () => (cached ??= { value: parseEnv(schema, process.env) }).value;
}

// The groups the running server needs. Add each new getter here, except those
// that only a script uses.
const runtimeGroups: (() => unknown)[] = [];

export function validateConfig(groups = runtimeGroups): void {
  for (const getGroup of groups) getGroup();
}
