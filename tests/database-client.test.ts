import { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { closePool } from "./support/pool";

// The pool itself, without a database: creating it opens no connection.

const url = "postgres://user:password@127.0.0.1:5432/app";

afterEach(async () => {
  await closePool();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("importing the database modules", () => {
  // `next build` imports the route modules in the same way.
  it.each([
    "@/shared/db/client",
    "@/shared/db/health",
    "@/app/api/health/route",
    "@/app/api/health/ready/route",
  ])("%s reads no database variable and opens no connection", async (path) => {
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("DATABASE_URL_DIRECT", "");
    const connect = vi.spyOn(Socket.prototype, "connect");
    vi.resetModules();
    const environment = process.env;
    const read: string[] = [];
    process.env = new Proxy(environment, {
      get(target, name) {
        read.push(String(name));
        return Reflect.get(target, name);
      },
    });

    try {
      await import(path);
    } finally {
      process.env = environment;
    }

    expect(read.filter((name) => name.startsWith("DATABASE"))).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(globalThis).not.toHaveProperty("suppotPool");
  });
});

describe("getPool", () => {
  it("creates the pool on first use and opens no connection for it", async () => {
    vi.stubEnv("DATABASE_URL", url);
    const connect = vi.spyOn(Socket.prototype, "connect");
    const { getPool } = await import("@/shared/db/client");
    expect(globalThis).not.toHaveProperty("suppotPool");

    const pool = getPool();

    expect(getPool()).toBe(pool);
    expect(globalThis).toHaveProperty("suppotPool", pool);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(["development", "production", "test"])(
    "gives a reloaded module the same pool in %s",
    async (mode) => {
      vi.stubEnv("NODE_ENV", mode);
      vi.stubEnv("DATABASE_URL", url);
      const first = await import("@/shared/db/client");
      const pool = first.getPool();

      vi.resetModules();
      const second = await import("@/shared/db/client");

      expect(second).not.toBe(first);
      expect(second.getPool()).toBe(pool);
    },
  );

  it("limits the wait for a connection and sets no startup parameter", async () => {
    vi.stubEnv("DATABASE_URL", url);
    const { getPool } = await import("@/shared/db/client");

    const { options } = getPool();

    expect(options.connectionTimeoutMillis).toBe(5000);
    expect(options).not.toHaveProperty("statement_timeout");
    expect(options).not.toHaveProperty("options");
  });
});

describe("closePool", () => {
  it("ends the pool and forgets it", async () => {
    vi.stubEnv("DATABASE_URL", url);
    const { closePool, getPool } = await import("@/shared/db/client");
    const pool = getPool();

    await closePool();

    expect(pool.ended).toBe(true);
    expect(globalThis).not.toHaveProperty("suppotPool");
  });

  it("does nothing, and reads no variable, when no pool was created", async () => {
    vi.stubEnv("DATABASE_URL", "");
    const { closePool } = await import("@/shared/db/client");

    await expect(closePool()).resolves.toBeUndefined();

    expect(globalThis).not.toHaveProperty("suppotPool");
  });
});
