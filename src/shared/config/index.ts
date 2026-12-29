import "server-only";
import { z } from "zod";

/** Its message and `variables` hold variable names only, never values. */
export class ConfigError extends Error {
  constructor(
    problems: string[],
    readonly variables: string[],
  ) {
    super(`Invalid environment: ${problems.join(", ")}`);
    this.name = "ConfigError";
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

  // Zod's own messages are dropped, because they may quote the input.
  const problems = new Set<string>();
  const variables = new Set<string>();

  for (const { path } of parsed.error.issues) {
    // A rule on the whole group has no path: name all of its variables.
    const names = path.length > 0 ? [String(path[0])] : keysOf(schema);

    for (const name of names) variables.add(name);
    problems.add(
      path.length > 0
        ? `${names[0]} is ${set[names[0]] === undefined ? "missing" : "invalid"}`
        : `a rule across ${names.join(", ") || "variables"} failed`,
    );
  }

  throw new ConfigError([...problems], [...variables]);
}

function keysOf(schema: z.ZodType): string[] {
  return schema instanceof z.ZodObject ? Object.keys(schema.shape) : [];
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
