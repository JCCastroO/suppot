// Imports one PDF without the admin UI (spec 05).
// Run it with `npm run ingest -- <file.pdf>` (ADR 0009).
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import { ingestDocument } from "@/features/knowledge";

import { codeOf, runCommand } from "./run-command";

async function readInput(path: string): Promise<Uint8Array | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    console.error(`Could not read ${path}: ${codeOf(error) ?? "unknown error"}`);
    return undefined;
  }
}

async function ingest(args: string[]): Promise<boolean> {
  const [path] = args;
  if (args.length !== 1 || !path) {
    console.error("Usage: npm run ingest -- <file.pdf>");
    return false;
  }

  const bytes = await readInput(path);
  if (!bytes) return false;

  const result = await ingestDocument({ name: basename(path), bytes });
  if (!result.ok) {
    const { code, message } = result.error;
    console.error(`Import failed: ${code}. ${message}`);
    return false;
  }

  const { id, name, status, pageCount } = result.value;
  console.log(
    `id: ${id}\nname: ${name}\nstatus: ${status}\npages: ${pageCount}`,
  );
  return true;
}

runCommand(() => ingest(process.argv.slice(2)));
