import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs the real eslint.config.mjs on source text given a virtual file path.

const root = fileURLToPath(new URL("../", import.meta.url));
const eslint = new ESLint({ cwd: root });

const boundaries = "boundaries/dependencies";
const deepImport = "no-restricted-imports";

const features = ["knowledge", "chat", "usage", "access"];
const allowedGraph: Record<string, string[]> = {
  chat: ["knowledge", "usage"],
  knowledge: ["usage"],
  usage: [],
  access: [],
};

// An existing internal file in each feature, so the tests cover targets that
// resolve. Removed when the tests finish.
const fixtureFolders: Record<string, string> = {};

beforeAll(() => {
  for (const feature of features) {
    const folder = mkdtempSync(
      join(root, "src/features", feature, "lint-fixture-"),
    );
    writeFileSync(join(folder, "internal.ts"), "export {};\n");
    fixtureFolders[feature] = basename(folder);
  }
});

afterAll(() => {
  for (const [feature, folder] of Object.entries(fixtureFolders)) {
    rmSync(join(root, "src/features", feature, folder), {
      recursive: true,
      force: true,
    });
  }
});

const internal = (feature: string) => `${fixtureFolders[feature]}/internal`;

async function lint(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(`${code}\n`, {
    filePath: join(root, filePath),
  });

  return result.messages.map((message) => String(message.ruleId));
}

const from = (specifier: string) => `import "${specifier}";`;

describe("lint boundaries", { timeout: 60_000 }, () => {
  describe("layers", () => {
    it.each([
      ["src/app/a.ts", "@/features/chat"],
      ["src/app/a.ts", "@/shared/ui/fonts/LICENSE.txt"],
      ["src/app/(public)/a.ts", "../layout"],
      ["src/features/chat/server/a.ts", "@/shared/ui/fonts/LICENSE.txt"],
      ["src/shared/lib/a.ts", "../ui/fonts/LICENSE.txt"],
    ])("lets %s import %s", async (file, specifier) => {
      expect(await lint(file, from(specifier))).toEqual([]);
    });

    it.each([
      ["src/shared/lib/a.ts", "@/features/knowledge"],
      ["src/shared/lib/a.ts", "../../features/knowledge"],
      ["src/shared/lib/a.ts", "@/app/(public)/page"],
      ["src/features/chat/server/a.ts", "@/app/(public)/page"],
    ])("stops %s from importing %s", async (file, specifier) => {
      expect(await lint(file, from(specifier))).toEqual([boundaries]);
    });
  });

  describe("feature graph", () => {
    const pairs = features.flatMap((source) =>
      features
        .filter((target) => target !== source)
        .map((target) => ({
          source,
          target,
          expected: allowedGraph[source].includes(target) ? [] : [boundaries],
        })),
    );

    it.each(pairs)(
      "$source importing $target reports $expected",
      async ({ source, target, expected }) => {
        const file = `src/features/${source}/server/a.ts`;

        expect(await lint(file, from(`@/features/${target}`))).toEqual(
          expected,
        );
      },
    );

    it.each([
      'export * from "@/features/chat";',
      'import type { A } from "@/features/chat";\nexport type B = A;',
      'export const load = () => import("@/features/chat");',
    ])("also checks %s", async (code) => {
      expect(await lint("src/features/usage/server/a.ts", code)).toEqual([
        boundaries,
      ]);
    });
  });

  describe("a feature's own files", () => {
    it("can be imported with relative paths", async () => {
      const file = "src/features/chat/server/a.ts";

      expect(await lint(file, from(`../${internal("chat")}`))).toEqual([]);
      expect(await lint(file, from("../index"))).toEqual([]);
    });
  });

  describe("another feature's internal files", () => {
    const chatFile = "src/features/chat/server/a.ts";

    it("rejects a deep alias import of a file that does not exist", async () => {
      // Nothing resolves it, so only the path pattern can catch it.
      expect(
        await lint(chatFile, from("@/features/knowledge/server/x")),
      ).toEqual([deepImport]);
    });

    it("rejects a deep alias import of an existing file", async () => {
      // The boundaries error also proves that the plugin resolves @/*.
      expect(
        await lint(
          chatFile,
          from(`@/features/knowledge/${internal("knowledge")}`),
        ),
      ).toEqual(expect.arrayContaining([deepImport, boundaries]));
    });

    it("rejects a relative import, even along an allowed edge", async () => {
      const specifier = `../../knowledge/${internal("knowledge")}`;

      expect(await lint(chatFile, from(specifier))).toEqual([boundaries]);
    });

    it("rejects a relative import of a file that does not exist", async () => {
      expect(
        await lint(chatFile, from("../../knowledge/server/x")),
      ).toEqual([boundaries]);
    });

    it("rejects it from app too", async () => {
      const specifier = `../features/chat/${internal("chat")}`;

      expect(await lint("src/app/a.ts", from(specifier))).toEqual([boundaries]);
    });
  });

  describe.each([
    { file: "src/instrumentation.ts", toSrc: "." },
    { file: "scripts/a.ts", toSrc: "../src" },
    { file: "tests/a.ts", toSrc: "../src" },
  ])("$file", ({ file, toSrc }) => {
    it("can import shared and a feature through index.ts", async () => {
      const code = [
        from("@/features/chat"),
        from("@/shared/ui/fonts/LICENSE.txt"),
      ].join("\n");

      expect(await lint(file, code)).toEqual([]);
    });

    it("cannot import a feature's internal file", async () => {
      expect(
        await lint(file, from(`${toSrc}/features/chat/${internal("chat")}`)),
      ).toEqual([boundaries]);
      expect(await lint(file, from("@/features/chat/server/x"))).toEqual([
        deepImport,
      ]);
    });
  });

  describe("test helpers", () => {
    const helper = from("../../../../tests/support/database");

    it.each([
      "src/features/chat/server/a.test.ts",
      "src/features/chat/server/a.integration.test.ts",
      "src/features/chat/ui/a.test.tsx",
    ])("can be imported by %s", async (file) => {
      expect(await lint(file, helper)).toEqual([]);
    });

    it.each([
      "src/features/chat/server/a.ts",
      "src/shared/db/a.ts",
      "src/shared/db/a.test.ts",
      "src/app/api/a.ts",
      "src/app/api/a.test.ts",
    ])("cannot be imported by %s", async (file) => {
      const toRoot = "../".repeat(file.split("/").length - 1);

      expect(
        await lint(file, from(`${toRoot}tests/support/database`)),
      ).toEqual([boundaries]);
    });
  });

  describe.each([
    { file: "tests/e2e/a.e2e.ts", toRoot: "../.." },
    { file: "playwright.config.ts", toRoot: "." },
  ])("$file", ({ file, toRoot }) => {
    it("can import a test helper and packages", async () => {
      const code = [
        from(`${toRoot}/tests/support/database`),
        from("@playwright/test"),
      ].join("\n");

      expect(await lint(file, code)).toEqual([]);
    });

    it.each([
      "@/features/chat",
      "@/shared/ui/fonts/LICENSE.txt",
      "src/instrumentation",
    ])("cannot import %s", async (target) => {
      const specifier = target.startsWith("src/")
        ? `${toRoot}/${target}`
        : target;

      expect(await lint(file, from(specifier))).toEqual([boundaries]);
    });
  });

  describe("the OpenAI SDK", () => {
    const imports = [
      'import "openai";',
      'import OpenAI from "openai";\nexport const client = OpenAI;',
      'import "openai/resources";',
      'import "openai/resources/embeddings";',
      'import type { OpenAI } from "openai";\nexport type A = OpenAI;',
      'import type { Embedding } from "openai/resources/embeddings";\nexport type A = Embedding;',
      'export * from "openai";',
      'export { OpenAI } from "openai";',
      'export type { Embedding } from "openai/resources/embeddings";',
      'export const load = () => import("openai");',
      'export const load = () => import("openai/resources");',
    ];

    it.each(imports)("cannot be imported by a feature: %s", async (code) => {
      expect(await lint("src/features/chat/server/a.ts", code)).toEqual([
        boundaries,
      ]);
    });

    it.each([
      "src/features/chat/server/a.test.ts",
      "src/app/a.ts",
      "src/shared/db/a.ts",
      "src/shared/lib/a.ts",
      "src/instrumentation.ts",
      "scripts/a.ts",
      "tests/a.ts",
    ])("cannot be imported by %s", async (file) => {
      expect(await lint(file, from("openai"))).toEqual([boundaries]);
      expect(await lint(file, from("openai/resources"))).toEqual([boundaries]);
    });

    it.each(imports)("can be imported in src/shared/ai: %s", async (code) => {
      expect(await lint("src/shared/ai/a.ts", code)).toEqual([]);
    });

    it("can be imported in a subfolder of src/shared/ai", async () => {
      expect(await lint("src/shared/ai/sub/a.ts", from("openai"))).toEqual([]);
    });

    it("does not stop other packages or Node modules", async () => {
      const code = [from("zod"), from("node:crypto"), from("next/server")];

      expect(
        await lint("src/features/chat/server/a.ts", code.join("\n")),
      ).toEqual([]);
    });

    it("leaves deep feature imports rejected in src/shared/ai", async () => {
      expect(
        await lint("src/shared/ai/a.ts", from("@/features/chat/server/x")),
      ).toEqual([deepImport]);
      expect(
        await lint(
          "src/shared/ai/a.ts",
          from(`@/features/chat/${internal("chat")}`),
        ),
      ).toEqual(expect.arrayContaining([deepImport, boundaries]));
    });
  });

  describe("iron-session", () => {
    const imports = [
      'import "iron-session";',
      'import type { SessionOptions } from "iron-session";\nexport type A = SessionOptions;',
      'export { sealData } from "iron-session";',
      'export const load = () => import("iron-session");',
    ];

    it.each(imports)("can be imported in features/access: %s", async (code) => {
      expect(await lint("src/features/access/server/a.ts", code)).toEqual([]);
    });

    it.each(imports)("cannot be imported by a feature: %s", async (code) => {
      expect(await lint("src/features/chat/server/a.ts", code)).toEqual([
        boundaries,
      ]);
    });

    it.each([
      "src/features/knowledge/server/a.ts",
      "src/features/usage/server/a.ts",
      "src/app/a.ts",
      "src/shared/lib/a.ts",
      "src/shared/ai/a.ts",
      "src/instrumentation.ts",
      "scripts/a.ts",
      "tests/a.ts",
    ])("cannot be imported by %s", async (file) => {
      expect(await lint(file, from("iron-session"))).toEqual([boundaries]);
    });
  });

  describe("src/instrumentation-client.ts", () => {
    const file = "src/instrumentation-client.ts";

    it("can import packages", async () => {
      expect(await lint(file, from("zod"))).toEqual([]);
    });

    it.each(["./features/chat", "./shared/ui/fonts/LICENSE.txt"])(
      "cannot import %s",
      async (specifier) => {
        expect(await lint(file, from(specifier))).toEqual([boundaries]);
      },
    );
  });

  describe("files outside the layers", () => {
    it.each(["src/lib/a.ts", "src/proxy.ts", "src/features/a.ts"])(
      "rejects %s",
      async (file) => {
        expect(await lint(file, "export {};")).toEqual([
          "boundaries/no-unknown-files",
        ]);
      },
    );

    it("cannot be imported from a layer", async () => {
      expect(
        await lint("src/app/a.ts", from("../../next.config")),
      ).toEqual([boundaries]);
    });
  });
});
