import { cpSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectRoot } from "./command";

/**
 * Copies what drizzle-kit reads into a temporary folder. Tests run it there, so
 * that they neither see the developer's .env.local nor write to drizzle/.
 */
export function createProjectCopy() {
  const folder = mkdtempSync(join(tmpdir(), "suppot-project-"));
  const paths = [
    "package.json",
    "drizzle.config.ts",
    "drizzle",
    "src/shared/config",
    "src/shared/db",
  ];

  for (const path of paths) {
    cpSync(join(projectRoot, path), join(folder, path), { recursive: true });
  }

  const modules = join(folder, "node_modules");
  symlinkSync(join(projectRoot, "node_modules"), modules, "junction");

  return {
    folder,
    remove() {
      // Unlink first, so that nothing can follow the link while deleting.
      unlinkSync(modules);
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
