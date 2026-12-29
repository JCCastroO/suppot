import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import * as config from "@/shared/config";
import {
  databaseUrlSchema,
  directDatabaseUrlSchema,
} from "@/shared/config/database";
import * as env from "@/shared/config/env";

const source = (path: string) =>
  readFileSync(new URL(`../src/shared/${path}`, import.meta.url), "utf8");

describe.each([
  { schema: databaseUrlSchema, name: "DATABASE_URL" },
  { schema: directDatabaseUrlSchema, name: "DATABASE_URL_DIRECT" },
])("the schema of $name", ({ schema, name }) => {
  it.each([
    "postgres://suppot:suppot@127.0.0.1:5432/suppot",
    "postgresql://user:secret@db.example.com/app?sslmode=require",
  ])("accepts %s", (url) => {
    expect(env.parseEnv<object>(schema, { [name]: url })).toEqual({ [name]: url });
  });

  it.each([
    "",
    "suppot",
    "https://example.com/db",
    "mysql://user@127.0.0.1/db",
    "postgresqlx://user@127.0.0.1/db",
    // Valid URLs for the WHATWG parser, but without "//".
    "postgres:user@host/db",
    "postgres:/db",
    "postgresql:user@host",
  ])("rejects '%s'", (url) => {
    expect(() => env.parseEnv<object>(schema, { [name]: url })).toThrow(name);
  });
});

describe("files that drizzle-kit loads outside Next.js", () => {
  it.each(["config/env.ts", "config/database.ts", "db/schema.ts"])(
    "%s imports neither server-only nor @/*",
    (path) => {
      expect(source(path)).not.toMatch(
        /(from|import)\s*\(?\s*["'](server-only|@\/)/,
      );
    },
  );

  it("keeps the config index server-only, with the same exports", () => {
    expect(source("config/index.ts")).toContain('import "server-only";');
    expect(config.parseEnv).toBe(env.parseEnv);
    expect(config.ConfigError).toBe(env.ConfigError);
  });

  it("has an empty schema", async () => {
    expect(Object.keys(await import("@/shared/db/schema"))).toEqual([]);
  });
});
