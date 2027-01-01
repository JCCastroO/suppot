// Adds to the standalone build the files that server.js serves but `next build`
// leaves out (spec 13). Run it with `npm run standalone:assemble`, after each
// build. It takes the project folder, which only the tests give.
import { cpSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const project = resolve(process.argv[2] ?? join(import.meta.dirname, ".."));

const copies = [
  [".next/static", ".next/standalone/.next/static"],
  ["public", ".next/standalone/public"],
];

for (const [from, to] of copies) {
  const target = join(project, to);
  // Or files that the source no longer has would stay.
  rmSync(target, { recursive: true, force: true });
  cpSync(join(project, from), target, { recursive: true });
}
