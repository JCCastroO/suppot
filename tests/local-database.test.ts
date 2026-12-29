import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import packageJson from "../package.json";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r", "");

describe("the local database", () => {
  const compose = read("compose.yaml");

  it("runs pgvector on PostgreSQL 18 with a named volume", () => {
    expect(compose).toContain("image: pgvector/pgvector:pg18");
    expect(compose).toContain("- db-data:/var/lib/postgresql\n");
    expect(compose).toMatch(/^volumes:\n {2}db-data:$/m);
  });

  it("publishes the port on the loopback address only", () => {
    expect(compose).toContain('- "127.0.0.1:5432:5432"');
  });

  it("checks health over TCP", () => {
    expect(compose).toMatch(/test: \["CMD", "pg_isready", "-h", "127\.0\.0\.1"/);
  });

  it("has the database scripts", () => {
    expect(packageJson.scripts).toMatchObject({
      "db:up": "docker compose up -d --wait",
      "db:generate": "drizzle-kit generate",
      "db:migrate": "drizzle-kit migrate",
    });
  });

  it("starts with a custom migration that enables vector", () => {
    const journal = JSON.parse(read("drizzle/meta/_journal.json"));

    expect(journal.entries[0].tag).toBe("0000_enable-pgvector");
    expect(read("drizzle/0000_enable-pgvector.sql")).toContain(
      "CREATE EXTENSION IF NOT EXISTS vector;",
    );
  });

  it("has example values that match the Compose file", () => {
    const url = "postgres://suppot:suppot@127.0.0.1:5432/suppot";
    const lines = read(".env.example").split(/\r?\n/);

    expect(lines).toContain(`DATABASE_URL=${url}`);
    expect(lines).toContain(`DATABASE_URL_DIRECT=${url}`);
    for (const name of ["USER", "PASSWORD", "DB"]) {
      expect(compose).toContain(`POSTGRES_${name}: suppot`);
    }
  });

  it("is explained in the README", () => {
    const readme = read("README.md").replace(/\s+/g, " ");

    expect(readme).toContain("npm run db:up");
    expect(readme).toContain("npm run db:migrate");
    expect(readme).toContain("npx vitest run --project unit");
    expect(readme).toContain("Never edit an applied migration");
    expect(readme).toContain("regenerate");
  });

  it("installs the database libraries at exact versions", () => {
    expect(packageJson.dependencies).toMatchObject({
      "drizzle-orm": "0.45.4",
      pg: "8.23.1",
    });
    expect(packageJson.devDependencies).toMatchObject({
      "drizzle-kit": "0.31.11",
      "@types/pg": "8.23.1",
      "@testcontainers/postgresql": "12.2.4",
      tsx: "4.23.18",
    });
  });
});
