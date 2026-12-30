// What the command-line scripts share: the environment, the report of an
// unexpected failure and the end of the process.
import { ConfigError } from "@/shared/config";
import { closePool } from "@/shared/db/client";
import { asIdentifier } from "@/shared/lib/logger";

/** The code of a system or database error, which a wrapper may hold. */
export function codeOf(error: unknown): string | undefined {
  const { code, cause } = (error ?? {}) as {
    code?: unknown;
    cause?: { code?: unknown };
  };

  return asIdentifier(code ?? cause?.code);
}

// The message and the stack can quote document text, a question or a secret.
function describeFailure(error: unknown): string {
  // Its message names variables only, never their values.
  if (error instanceof ConfigError) return error.message;

  const name = error instanceof Error ? asIdentifier(error.name) : undefined;
  return `Unexpected error: name=${name ?? "Unknown"} code=${codeOf(error) ?? "none"}`;
}

// Variables that are already set win over the file, which may be absent.
function loadEnvFile(): void {
  try {
    process.loadEnvFile(".env.local");
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
  }
}

async function run(command: () => Promise<boolean>): Promise<void> {
  try {
    loadEnvFile();
    if (!(await command())) process.exitCode = 1;
  } finally {
    // An open pool keeps the process alive.
    await closePool();
  }
}

/** Runs a script. `command` resolves with whether it succeeded. */
export function runCommand(command: () => Promise<boolean>): void {
  // Not awaited at the top level: the package is not an ES module.
  void run(command).catch((error: unknown) => {
    console.error(describeFailure(error));
    process.exitCode = 1;
  });
}
