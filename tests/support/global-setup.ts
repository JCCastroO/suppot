import type { TestProject } from "vitest/node";

import { startMigratedDatabase } from "./database-container";
import { templateDatabase } from "./server";

declare module "vitest" {
  interface ProvidedContext {
    databaseServerUrl: string;
  }
}

/** One container per run. Throws, and so fails the run, without Docker. */
export default async function setup(project: TestProject) {
  const { serverUrl, stop } = await startMigratedDatabase(templateDatabase);
  project.provide("databaseServerUrl", serverUrl);

  return stop;
}
