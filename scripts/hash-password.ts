// Prints the value of ADMIN_PASSWORD_HASH for a password typed at a prompt, so
// that the password stays out of the shell history (spec 06). It reads no
// variable and no env file.
// Run it with `npm run hash-password` (ADR 0009).
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

import { hashPassword } from "@/features/access";

const usage =
  "Usage: npm run hash-password\nIt takes no argument: it asks for the password.";

/**
 * Asks each question and resolves with the answers, or with undefined when the
 * input ends first, as with Ctrl+C. Nothing typed is shown.
 */
async function askHidden(questions: string[]): Promise<string[] | undefined> {
  const reader = createInterface({
    input: process.stdin,
    // In a terminal, readline turns the echo off and writes what is typed here.
    output: new Writable({ write: (_chunk, _encoding, done) => done() }),
    terminal: process.stdin.isTTY === true,
    // Or the up arrow at the second question would bring the first answer back.
    historySize: 0,
    crlfDelay: Infinity,
  });
  // Taken at once, so that no line of a piped input is lost.
  const lines = reader[Symbol.asyncIterator]();

  try {
    const answers: string[] = [];
    for (const question of questions) {
      // To stderr, so that stdout holds only the result.
      process.stderr.write(question);
      const line = await lines.next();
      process.stderr.write("\n");
      if (line.done) return undefined;
      answers.push(line.value);
    }
    return answers;
  } finally {
    // Also gives the terminal back its normal mode.
    reader.close();
  }
}

async function printHash(args: string[]): Promise<boolean> {
  // The arguments are not repeated: one of them may be the password.
  if (args.length > 0) {
    console.error(usage);
    return false;
  }

  const answers = await askHidden(["Password: ", "Repeat the password: "]);
  if (!answers) {
    console.error("Cancelled: no hash was made.");
    return false;
  }

  const [password, repeated] = answers;
  if (password !== repeated) {
    console.error("The two passwords are not the same.");
    return false;
  }

  const result = await hashPassword(password);
  if (!result.ok) {
    console.error(result.error.message);
    return false;
  }

  // Next.js expands $ in env files, so each one is escaped there.
  console.log(
    [
      "For .env.local (each $ escaped):",
      `ADMIN_PASSWORD_HASH=${result.value.replaceAll("$", "\\$")}`,
      "",
      "For Azure Key Vault or a process environment variable (not escaped):",
      result.value,
    ].join("\n"),
  );
  return true;
}

// No top-level await: the package is not an ES module.
void printHash(process.argv.slice(2)).then(
  (printed) => {
    if (!printed) process.exitCode = 1;
  },
  // The message of an unexpected error could quote the password.
  () => {
    console.error("Unexpected error: no hash was made.");
    process.exitCode = 1;
  },
);
