import { asc, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { getDb } from "@/shared/db/client";
import { usageDaily } from "@/shared/db/schema";
import { logger } from "@/shared/lib/logger";

import { createTestDatabase } from "../../../../tests/support/database";
import { closePool } from "../../../../tests/support/pool";
import { settleUsage, type Reservation } from "../index";
import { reserveCostAt } from "./reserve-cost";

// Settlements against a real database (ADR 0022).

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const spies = () => ({
  info: vi.spyOn(logger, "info").mockImplementation(() => {}),
  warn: vi.spyOn(logger, "warn").mockImplementation(() => {}),
  error: vi.spyOn(logger, "error").mockImplementation(() => {}),
});
let log: ReturnType<typeof spies>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("AI_PROVIDER", "fake");
});

beforeEach(() => {
  log = spies();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await getDb().delete(usageDaily);
});

afterAll(async () => {
  await closePool();
  vi.unstubAllEnvs();
  await database?.drop();
});

const rows = () =>
  getDb().select().from(usageDaily).orderBy(asc(usageDaily.date), asc(usageDaily.subject));

const row = (
  date: string,
  costMicros: number,
  inputTokens = 0,
  outputTokens = 0,
) => ({
  date,
  subject: "global",
  questions: 0,
  inputTokens,
  outputTokens,
  costMicros,
});

/** 1000 millionths, reserved on the last day of March. */
async function reserve(day = "2026-03-31T23:59:00Z"): Promise<Reservation> {
  const reserved = await reserveCostAt(
    { embeddingTokens: 50_000 },
    { now: new Date(day), capMicros: 1_000_000 },
  );
  if (!reserved.ok) throw new Error("The reservation was refused");

  return reserved.value;
}

// 100 embedding, 30 input and 8 output tokens cost 9 millionths.
const usage = { embeddingTokens: 100, inputTokens: 30, outputTokens: 8 };

function expectNoLog() {
  expect(log.info).not.toHaveBeenCalled();
  expect(log.warn).not.toHaveBeenCalled();
  expect(log.error).not.toHaveBeenCalled();
}

describe("settleUsage", () => {
  it("replaces the reserved cost and adds the tokens, with no log", async () => {
    await reserve();
    const reservation = await reserve();

    await settleUsage(reservation, usage);

    // The other reservation is not settled, and keeps its cost.
    expect(await rows()).toEqual([row("2026-03-31", 1009, 130, 8)]);
    expectNoLog();
  });

  it("changes no other row of the same day", async () => {
    const visitor = {
      ...row("2026-03-31", 500, 40, 20),
      subject: "visitor:example",
      questions: 3,
    };
    await getDb().insert(usageDaily).values(visitor);
    const reservation = await reserve();

    await settleUsage(reservation, usage);

    expect(await rows()).toEqual([row("2026-03-31", 9, 130, 8), visitor]);
  });

  it("adds the tokens of a second settlement to the first", async () => {
    const first = await reserve();
    const second = await reserve();

    await settleUsage(first, usage);
    await settleUsage(second, { embeddingTokens: 50 });

    expect(await rows()).toEqual([row("2026-03-31", 10, 180, 8)]);
  });

  it("keeps the cost of a reservation that is never settled", async () => {
    await reserve();

    expect(await rows()).toEqual([row("2026-03-31", 1000)]);
  });

  it.each(["2026-04-01T00:00:01Z", "2026-05-02T10:00:00Z"])(
    "corrects the day of the reservation when it is now %s",
    async (now) => {
      const reservation = await reserve();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(now));
      await reserve(now);

      await settleUsage(reservation, usage);

      expect(await rows()).toEqual([
        row("2026-03-31", 9, 130, 8),
        row(now.slice(0, 10), 1000),
      ]);
    },
  );

  it("records a cost above the reserved one in full, with a warning", async () => {
    const reservation = await reserve();

    await settleUsage(reservation, { embeddingTokens: 60_000 });

    expect(await rows()).toEqual([row("2026-03-31", 1200, 60_000)]);
    expect(log.warn).toHaveBeenCalledExactlyOnceWith(
      { date: "2026-03-31", reservedMicros: 1000, costMicros: 1200 },
      expect.any(String),
    );
    expect(log.error).not.toHaveBeenCalled();
  });

  it("logs no warning for a cost equal to the reserved one", async () => {
    const reservation = await reserve();

    await settleUsage(reservation, { embeddingTokens: 50_000 });

    expectNoLog();
  });

  it("logs a missing row as an error, and writes nothing", async () => {
    const reservation = { date: "2026-03-31", costMicros: 1000 };

    await expect(settleUsage(reservation, usage)).resolves.toBeUndefined();

    expect(await rows()).toEqual([]);
    expect(log.error).toHaveBeenCalledExactlyOnceWith(
      { date: "2026-03-31", reservedMicros: 1000, costMicros: 9 },
      expect.any(String),
    );
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("logs a database error and does not reject", async () => {
    const reservation = await reserve();
    await getDb().execute(sql`alter table usage_daily rename to usage_away`);

    try {
      await expect(
        settleUsage(reservation, usage),
      ).resolves.toBeUndefined();
    } finally {
      await getDb().execute(sql`alter table usage_away rename to usage_daily`);
    }

    expect(await rows()).toEqual([row("2026-03-31", 1000)]);
    expect(log.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        date: "2026-03-31",
        reservedMicros: 1000,
        err: expect.any(Error),
      }),
      expect.any(String),
    );
  });
});
