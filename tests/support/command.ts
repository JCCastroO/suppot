import { exec } from "node:child_process";
import { fileURLToPath } from "node:url";

export const projectRoot = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Runs a command line in a shell, which Windows needs for npm. The child gets
 * only the database variables given here, not the ones of this process.
 */
export function runCommand(
  command: string,
  { cwd = projectRoot, env = {} as Record<string, string> } = {},
): Promise<{ succeeded: boolean; output: string }> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.toUpperCase().startsWith("DATABASE_URL"),
    ),
  );

  return new Promise((resolve) => {
    exec(
      command,
      { cwd, env: { ...inherited, ...env } as NodeJS.ProcessEnv },
      (error, stdout, stderr) =>
        resolve({ succeeded: !error, output: `${stdout}${stderr}` }),
    );
  });
}
