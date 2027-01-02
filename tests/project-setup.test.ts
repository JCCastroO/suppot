import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import nextConfig from "../next.config";
import packageJson from "../package.json";
import tsconfig from "../tsconfig.json";

const root = new URL("../", import.meta.url);

function read(path: string): string {
  return readFileSync(new URL(path, root), "utf8");
}

function major(version: string): string | undefined {
  return version.match(/\d+/)?.[0];
}

const dependencies: Record<string, string> = {
  ...packageJson.dependencies,
  ...packageJson.devDependencies,
};

describe("project setup", () => {
  it("pins Node 24 and matching Node types", () => {
    expect(read(".nvmrc").trim()).toBe("24");
    expect(major(dependencies["@types/node"])).toBe("24");
  });

  it("installs the libraries at exact versions of the agreed majors", () => {
    expect(dependencies).toMatchObject({
      zod: expect.stringMatching(/^4\.\d+\.\d+$/),
      unpdf: "3.1.1",
      "gpt-tokenizer": "4.1.2",
      pino: expect.stringMatching(/^10\.\d+\.\d+$/),
      vitest: expect.stringMatching(/^5\.\d+\.\d+$/),
      "eslint-plugin-boundaries": expect.stringMatching(/^7\.\d+\.\d+$/),
    });
    expect(packageJson.dependencies).toMatchObject({
      openai: expect.stringMatching(/^7\.\d+\.\d+$/),
    });
    expect(dependencies).toHaveProperty("server-only");
    expect(major(dependencies.typescript)).toBe("5");
  });

  it("has the Argon2 library at an exact version, with its Linux builds", () => {
    expect(packageJson.dependencies["@node-rs/argon2"]).toBe("2.2.2");
    // `npm ci` installs only what the lock file lists.
    const { packages } = JSON.parse(read("package-lock.json"));
    for (const build of ["linux-x64-gnu", "linux-x64-musl"]) {
      expect(packages).toHaveProperty(
        [`node_modules/@node-rs/argon2-${build}`, "version"],
        "2.2.2",
      );
    }
  });

  it("has iron-session as a runtime dependency at an exact version", () => {
    expect(packageJson.dependencies["iron-session"]).toBe("9.1.1");
  });

  it("has esbuild, which bundles a command, at an exact version", () => {
    expect(packageJson.devDependencies.esbuild).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("builds the standalone output, with a public/ folder to copy into it", () => {
    expect(nextConfig.output).toBe("standalone");
    // Git keeps no empty folder.
    const { stdout } = spawnSync("git", ["ls-files", "public"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(stdout.trim()).not.toBe("");
  });

  it("keeps the App Router, strict mode, Tailwind and the @/* alias", () => {
    expect(existsSync(new URL("src/app/layout.tsx", root))).toBe(true);
    expect(tsconfig.compilerOptions.strict).toBe(true);
    expect(tsconfig.compilerOptions.paths["@/*"]).toEqual(["./src/*"]);
    expect(read("src/app/globals.css")).toContain('@import "tailwindcss"');
  });

  it("generates route types before type checking", () => {
    expect(packageJson.scripts).toHaveProperty(
      "typecheck",
      "next typegen && tsc --noEmit",
    );
  });

  it("does not ignore .env.example, but still ignores local env files", () => {
    // git check-ignore exits 0 for an ignored path and 1 otherwise.
    const isIgnored = (path: string) =>
      spawnSync("git", ["check-ignore", "--quiet", "--no-index", path], {
        cwd: root,
      }).status;

    expect(existsSync(new URL(".env.example", root))).toBe(true);
    expect(isIgnored(".env.example")).toBe(1);
    expect(isIgnored(".env.local")).toBe(0);
  });

  it("has removed the Neon config but still ignores .neon", () => {
    expect(existsSync(new URL("neon.ts", root))).toBe(false);
    expect(dependencies).not.toHaveProperty("@neon/config");
    expect(dependencies).not.toHaveProperty("@neon/env");
    expect(read(".gitignore").split(/\r?\n/)).toContain(".neon");
  });

  it("has no dark theme styles", () => {
    expect(read("src/app/globals.css")).not.toContain("prefers-color-scheme");
    expect(read("src/app/(public)/page.tsx")).not.toContain("dark:");
  });

  it("has none of the SVG files of create-next-app, and no reference", () => {
    const files = ["file", "globe", "next", "vercel", "window"].map(
      (name) => `${name}.svg`,
    );
    for (const file of files) {
      expect(existsSync(new URL(`public/${file}`, root))).toBe(false);
    }
    // git grep exits 1 when nothing matches.
    const patterns = files.flatMap((file) => ["-e", `/${file}`]);
    const search = spawnSync(
      "git",
      ["grep", "--untracked", "--fixed-strings", ...patterns, "--", "src"],
      { cwd: root },
    );
    expect(search.status).toBe(1);
  });

  it("leaves the font of the body to Tailwind, which uses Geist", () => {
    const css = read("src/app/globals.css");

    expect(css).not.toContain("font-family");
    expect(css).toContain("--font-sans: var(--font-geist-sans);");
  });

  it("loads fonts from local files", () => {
    const layout = read("src/app/layout.tsx");

    expect(layout).toContain("next/font/local");
    expect(layout).not.toContain("next/font/google");
  });
});
