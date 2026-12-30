import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import setup from "./support/e2e-global-setup";

// What the setup of Playwright gives to the server and to the tests (ADR 0019).
// No Docker is used here.

const startMigratedDatabase = vi.hoisted(() => vi.fn());

vi.mock("./support/database-container", () => ({ startMigratedDatabase }));

const container = "postgres://test:test@localhost:1/suppot_e2e";
const developer = "postgres://suppot:suppot@127.0.0.1:5432/suppot";
const stop = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  startMigratedDatabase.mockResolvedValue({ url: container, stop });
  vi.stubEnv("DATABASE_URL", developer);
  vi.stubEnv("E2E_DATABASE_URL", developer);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("end-to-end global setup", () => {
  it("replaces the database URLs of the shell with its own", async () => {
    await setup();

    expect(process.env.DATABASE_URL).toBe(container);
    expect(process.env.E2E_DATABASE_URL).toBe(container);
  });

  it("returns the function that removes the container", async () => {
    const teardown = await setup();
    expect(stop).not.toHaveBeenCalled();

    await teardown();

    expect(stop).toHaveBeenCalledOnce();
  });

  it("fails the run, before the server starts, without a database", async () => {
    startMigratedDatabase.mockRejectedValue(new Error("need Docker"));

    await expect(setup()).rejects.toThrow("need Docker");
  });
});
