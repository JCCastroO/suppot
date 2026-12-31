import "server-only";
import type { z } from "zod";

import { adminPasswordSchema } from "./admin-password";
import { aiSchema } from "./ai";
import { databaseUrlSchema } from "./database";
import { parseEnv } from "./env";
import { retrievalSchema } from "./retrieval";
import { sessionSchema } from "./session";
import { turnstileSchema, turnstileSiteKeySchema } from "./turnstile";
import { usageSchema } from "./usage";

export { ConfigError, parseEnv } from "./env";

/** A getter for one group of variables: parsed on first use, then cached. */
export function configGroup<T>(schema: z.ZodType<T>): () => T {
  let cached: { value: T } | undefined;

  return () => (cached ??= { value: parseEnv(schema, process.env) }).value;
}

export const getDatabaseConfig = configGroup(databaseUrlSchema);
export const getAiConfig = configGroup(aiSchema);
export const getRetrievalConfig = configGroup(retrievalSchema);
export const getAdminPasswordConfig = configGroup(adminPasswordSchema);
export const getSessionConfig = configGroup(sessionSchema);
export const getUsageConfig = configGroup(usageSchema);
export const getTurnstileConfig = configGroup(turnstileSchema);
export const getTurnstileSiteKeyConfig = configGroup(turnstileSiteKeySchema);

// The groups the running server needs. Add each new getter here, except those
// that only a script uses.
const runtimeGroups: (() => unknown)[] = [
  getDatabaseConfig,
  getAiConfig,
  getRetrievalConfig,
  getAdminPasswordConfig,
  getSessionConfig,
  getUsageConfig,
  getTurnstileConfig,
  getTurnstileSiteKeyConfig,
];

export function validateConfig(groups = runtimeGroups): void {
  for (const getGroup of groups) getGroup();
}
