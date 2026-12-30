import { migrate } from "drizzle-orm/node-postgres/migrator";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TestProject } from "vitest/node";

import setup from "./support/global-setup";

// What the integration project's setup does when Docker or a migration fails,
// and after the run. No Docker is used here.

const container = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  getConnectionUri: () => "postgres://test:test@localhost:1/test",
}));

vi.mock("@testcontainers/postgresql", () => ({
  PostgreSqlContainer: class {
    start = container.start;
  },
}));
vi.mock("pg", () => ({
  Client: class {
    connect = async () => {};
    query = async () => {};
    end = async () => {};
  },
}));
vi.mock("drizzle-orm/node-postgres", () => ({ drizzle: vi.fn() }));
vi.mock("drizzle-orm/node-postgres/migrator", () => ({ migrate: vi.fn() }));

const project = { provide: vi.fn() } as unknown as TestProject;

beforeEach(() => {
  vi.resetAllMocks();
  container.start.mockResolvedValue(container);
});

describe("integration global setup", () => {
  it("fails the run when the container cannot start, naming Docker", async () => {
    container.start.mockRejectedValue(new Error("no container runtime"));

    await expect(setup(project)).rejects.toThrow(
      /need Docker.*Cause: no container runtime/,
    );
  });

  it("stops the container when a migration fails", async () => {
    vi.mocked(migrate).mockRejectedValue(new Error("bad migration"));

    await expect(setup(project)).rejects.toThrow("bad migration");
    expect(container.stop).toHaveBeenCalledOnce();
  });

  it("stops the container after the run", async () => {
    const teardown = await setup(project);
    expect(container.stop).not.toHaveBeenCalled();

    await teardown();

    expect(container.stop).toHaveBeenCalledOnce();
  });
});
