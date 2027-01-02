import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { matchesGlob, posix } from "node:path";
import { describe, expect, it } from "vitest";

import packageJson from "../package.json";

// Reads the Dockerfile and .dockerignore as text. The docker job of CI builds
// the image and checks how it behaves (tests/image/check-image.mts).

const root = new URL("../", import.meta.url);

const read = (path: string) =>
  readFileSync(new URL(path, root), "utf8").replaceAll("\r", "");

// Without comments and empty lines.
const lines = (path: string) =>
  read(path)
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"));

describe("the Dockerfile", () => {
  const dockerfile = lines("Dockerfile");
  const stages = Object.fromEntries(
    dockerfile
      .join("\n")
      .split(/^(?=FROM )/m)
      .map((stage) => [String(stage.match(/ AS (\S+)/)?.[1]), stage.trim().split("\n")]),
  );

  it("has three stages on the slim image of the Node version of .nvmrc", () => {
    const version = read(".nvmrc").trim();

    expect(dockerfile.filter((line) => line.startsWith("FROM "))).toEqual(
      ["dependencies", "build", "runtime"].map(
        (stage) => `FROM node:${version}-slim AS ${stage}`,
      ),
    );
  });

  it("installs the dependencies inside the image with npm ci", () => {
    expect(stages.dependencies).toContain(
      "COPY package.json package-lock.json ./",
    );
    expect(stages.dependencies).toContain("RUN npm ci");
    expect(stages.build).toContain(
      "COPY --from=dependencies /app/node_modules ./node_modules",
    );
  });

  it("bundles the command that deletes old conversations, after the build", () => {
    const runs = stages.build.filter((line) => line.startsWith("RUN "));

    expect(runs).toEqual([
      "RUN npm run build",
      "RUN npm run conversations:bundle",
    ]);
    // `server-only` throws without the condition.
    expect(packageJson.scripts["conversations:bundle"]).toBe(
      "esbuild scripts/delete-old-conversations.ts --bundle --platform=node " +
        "--conditions=react-server " +
        "--outfile=.next/commands/delete-old-conversations.js",
    );
  });

  it("takes no build argument", () => {
    expect(dockerfile.filter((line) => line.startsWith("ARG "))).toEqual([]);
  });

  it("holds only the standalone output, its files and the bundled command", () => {
    const copies = stages.runtime.filter((line) => /^(COPY|ADD) /.test(line));

    expect(copies).toEqual(
      [
        "/app/.next/standalone ./",
        "/app/.next/static ./.next/static",
        "/app/public ./public",
        "/app/.next/commands ./commands",
      ].map((paths) => `COPY --from=build --chown=node:node ${paths}`),
    );
    expect(stages.runtime.filter((line) => line.startsWith("RUN "))).toEqual([]);
  });

  it("listens on 0.0.0.0:3000 as a user that is not root", () => {
    expect(stages.runtime).toEqual(
      expect.arrayContaining([
        "ENV HOSTNAME=0.0.0.0",
        "ENV PORT=3000",
        "USER node",
      ]),
    );
  });

  it("starts server.js in the exec form, and nothing before it", () => {
    expect(stages.runtime.at(-1)).toBe('CMD ["node", "server.js"]');
    expect(dockerfile.join("\n")).not.toMatch(
      /^ENTRYPOINT|NEXT_MANUAL_SIG_HANDLE/m,
    );
  });
});

describe(".dockerignore", () => {
  const patterns = lines(".dockerignore");

  // A pattern that matches a folder also excludes what is in it.
  const isExcluded = (path: string) =>
    path.split("/").some((_, index, parts) => {
      const prefix = parts.slice(0, index + 1).join("/");
      return patterns.some((pattern) => matchesGlob(prefix, pattern));
    });

  it("has no exception, which isExcluded would not see", () => {
    expect(patterns.filter((pattern) => pattern.startsWith("!"))).toEqual([]);
  });

  it.each([
    ".git/config",
    ".env",
    ".env.local",
    ".env.production",
    "src/.env",
    "node_modules/next/package.json",
    ".next/BUILD_ID",
    "infra/main.tf",
    "docs/adr/0001.md",
    "tests/support/admin-env.ts",
    "src/shared/lib/some.test.ts",
    "src/shared/ui/some.test.tsx",
    ".neon",
    ".claude/settings.local.json",
  ])("excludes %s", (path) => {
    expect(isExcluded(path)).toBe(true);
  });

  // `next build` type checks the .ts files it is given, and fails on an import
  // of a file that is not there. The docker job of CI runs that build.
  it("leaves no file that imports an excluded file", () => {
    const { stdout } = spawnSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard"],
      { cwd: root, encoding: "utf8" },
    );
    const broken = stdout
      .split("\n")
      .filter((path) => /\.(ts|tsx|mts)$/.test(path) && !isExcluded(path))
      .flatMap((path) =>
        [...read(path).matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+|@\/[^"]+)"/g)]
          .map(([, source]) =>
            source.startsWith("@/")
              ? source.replace("@/", "src/")
              : posix.join(posix.dirname(path), source),
          )
          // With and without an extension.
          .filter((target) =>
            ["", ".ts", ".tsx"].some((end) => isExcluded(target + end)),
          )
          .map((target) => `${path} -> ${target}`),
      );

    expect(broken).toEqual([]);
  });

  it.each([
    "package.json",
    "package-lock.json",
    "next.config.ts",
    "tsconfig.json",
    "public/robots.txt",
    "src/instrumentation.ts",
    "src/features/knowledge/server/pdf-worker.ts",
    "scripts/delete-old-conversations.ts",
    "scripts/react-component.ts",
    "scripts/run-command.ts",
  ])("keeps %s", (path) => {
    expect(isExcluded(path)).toBe(false);
  });
});

describe("the README", () => {
  const readme = read("README.md").replace(/\s+/g, " ");

  it.each(["docker build -t suppot .", "docker run --rm -p 3000:3000"])(
    "says how to use the image: %s",
    (command) => {
      expect(readme).toContain(command);
    },
  );

  it.each([
    "| Startup | `/api/health` |",
    "| Liveness | `/api/health` |",
    "| Readiness | `/api/health` |",
    "| Manual and post-deploy check only | `/api/health/ready` |",
  ])("lists the probe: %s", (row) => {
    expect(readme).toContain(row);
  });
});
