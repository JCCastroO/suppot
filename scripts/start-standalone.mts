// `npm start`: runs the standalone server with the env files of the project,
// which server.js does not read: it changes to its own folder. They are loaded
// as `next dev` loads them, so a `\$` in them means `$`. The container starts
// server.js itself (ADR 0029). It takes the project folder, which only the
// tests give.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const project = resolve(process.argv[2] ?? join(import.meta.dirname, ".."));

// The @next/env that Next.js installs: the project does not depend on it.
const fromNext = createRequire(
  createRequire(import.meta.url).resolve("next/package.json"),
);
// A variable that is already set wins over the files.
fromNext("@next/env").loadEnvConfig(project, false);

createRequire(import.meta.url)(join(project, ".next/standalone/server.js"));
