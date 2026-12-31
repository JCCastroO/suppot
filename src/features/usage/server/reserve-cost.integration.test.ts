import { asc, sql } from "drizzle-orm";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { getDb } from "@/shared/db/client";
import { usageDaily } from "@/shared/db/schema";

import { createTestDatabase } from "../../../../tests/support/database";
import { closePool } from "../../../../tests/support/pool";
import { reserveCost } from "../index";
import { reserveCostAt } from "./reserve-cost";
import { usageLockKey } from "./usage-repository";

// Reservations against a real database (ADR 0022).

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("AI_PROVIDER", "fake");
  // Read once by `reserveCost`, and then cached.
  vi.stubEnv("MONTHLY_COST_CAP_USD", "0.005");
  // Only a question needs it: `reserveCost` is also called by scripts.
  vi.stubEnv("SESSION_SECRET", "");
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

// 50 embedding tokens are 1 millionth of a dollar.
const estimateOf = (micros: number) => ({ embeddingTokens: micros * 50 });

const paused = {
  ok: false,
  error: {
    code: "DEMO_PAUSED",
    message:
      "The demo has reached its monthly budget. It will be back next month.",
  },
};

const reserve = (micros: number, day: string, capMicros = 5000) =>
  reserveCostAt(estimateOf(micros), { now: new Date(day), capMicros });

const rows = () =>
  getDb()
    .select()
    .from(usageDaily)
    .orderBy(asc(usageDaily.date), asc(usageDaily.subject));

const row = (date: string, costMicros: number, subject = "global") => ({
  date,
  subject,
  questions: 0,
  inputTokens: 0,
  outputTokens: 0,
  costMicros,
});

const insert = (...values: ReturnType<typeof row>[]) =>
  getDb().insert(usageDaily).values(values);

/** A connection of its own, outside the pool of the app. */
async function connect() {
  const client = new Client({ connectionString: database.url });
  await client.connect();
  return client;
}

describe("reserveCost", () => {
  it("adds the estimate to today's global row, in UTC", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Already the next day in every time zone east of UTC.
    vi.setSystemTime(new Date("2026-03-09T23:30:00Z"));

    const first = await reserveCost(estimateOf(1000));
    const second = await reserveCost({
      embeddingTokens: 50,
      inputTokens: 10,
      outputTokens: 2,
    });

    expect(first).toEqual({
      ok: true,
      value: { date: "2026-03-09", costMicros: 1000 },
    });
    // 1 + 1 + 1 millionths.
    expect(second).toEqual({
      ok: true,
      value: { date: "2026-03-09", costMicros: 3 },
    });
    expect(await rows()).toEqual([row("2026-03-09", 1003)]);
  });

  it("needs no SESSION_SECRET", async () => {
    expect(process.env.SESSION_SECRET).toBe("");

    await expect(reserveCost(estimateOf(1))).resolves.toMatchObject({
      ok: true,
    });
  });

  it("uses the configured cap, and allows a total equal to it", async () => {
    await expect(reserveCost(estimateOf(5000))).resolves.toMatchObject({
      ok: true,
    });
    const before = await rows();

    await expect(reserveCost(estimateOf(1))).resolves.toEqual(paused);

    expect(await rows()).toEqual(before);
  });

  it("writes nothing when the estimate does not fit", async () => {
    await insert(row("2026-03-01", 4000));

    await expect(reserve(1001, "2026-03-09T12:00:00Z")).resolves.toEqual(
      paused,
    );

    expect(await rows()).toEqual([row("2026-03-01", 4000)]);
  });

  it("counts every day of the month, and no other row", async () => {
    await insert(
      row("2026-02-28", 9000),
      row("2026-03-01", 2000),
      row("2026-03-31", 2000),
      row("2026-04-01", 9000),
      row("2025-03-09", 9000),
      row("2026-03-09", 9000, "visitor:example"),
    );

    await expect(reserve(1001, "2026-03-09T12:00:00Z")).resolves.toEqual(
      paused,
    );
    await expect(reserve(1000, "2026-03-09T12:00:00Z")).resolves.toMatchObject({
      ok: true,
    });
  });

  it.each([
    ["2026-01-31", "2026-02-01"],
    ["2026-12-31", "2027-01-01"],
  ])("does not count the cost of %s on %s", async (lastDay, firstDay) => {
    await expect(reserve(5000, `${lastDay}T23:59:59.999Z`)).resolves.toEqual({
      ok: true,
      value: { date: lastDay, costMicros: 5000 },
    });

    await expect(reserve(5000, `${firstDay}T00:00:00.000Z`)).resolves.toEqual({
      ok: true,
      value: { date: firstDay, costMicros: 5000 },
    });
  });

  it("is one read committed transaction, with the lock on its own", async () => {
    // Whatever the default of the database is.
    await getDb().execute(sql`select 1`);
    const query = vi.spyOn(Client.prototype, "query");

    await reserve(10, "2026-03-09T12:00:00Z");

    const statements = query.mock.calls.map(([first]) => {
      const config = first as unknown as string | { text: string };
      return typeof config === "string" ? config : config.text;
    });
    expect(statements).toEqual([
      "begin isolation level read committed",
      "set local lock_timeout = '5s'",
      "select pg_advisory_xact_lock($1)",
      expect.stringMatching(/^select .*sum\(/),
      expect.stringMatching(/^insert into "usage_daily"/),
      "commit",
    ]);
    // All on the connection of the transaction.
    expect(new Set(query.mock.contexts).size).toBe(1);
  });

  it(
    "throws and writes nothing while another connection holds the lock",
    { timeout: 20_000 },
    async () => {
      const holder = await connect();

      try {
        await holder.query("select pg_advisory_lock($1)", [usageLockKey]);

        await expect(reserveCost(estimateOf(10))).rejects.toMatchObject({
          // lock_not_available
          cause: { code: "55P03" },
        });
        expect(await rows()).toEqual([]);
      } finally {
        await holder.end();
      }
    },
  );

  it("throws a database error, and returns no reservation", async () => {
    await getDb().execute(sql`alter table usage_daily rename to usage_away`);

    try {
      await expect(reserveCost(estimateOf(10))).rejects.toMatchObject({
        // undefined_table
        cause: { code: "42P01" },
      });
    } finally {
      await getDb().execute(sql`alter table usage_away rename to usage_daily`);
    }
  });
});

describe("parallel reservations", () => {
  // As many as the pool has connections. A query that asked for a second one
  // inside the transaction would find none, and fail.
  const parallel = 10;

  /**
   * Starts all the reservations, and lets them go only when each one waits for
   * the lock on a connection of its own.
   */
  async function race<T>(start: (index: number) => Promise<T>): Promise<T[]> {
    const holder = await connect();
    let results: Promise<T[]>;

    try {
      await holder.query("select pg_advisory_lock($1)", [usageLockKey]);
      results = Promise.all(
        Array.from({ length: parallel }, (_, index) => start(index)),
      );
      // Handled below. Without this, a failure here would also be unhandled.
      results.catch(() => {});

      await vi.waitFor(
        async () => {
          const { rows: waiting } = await holder.query(
            `select count(distinct pid)::int as count from pg_locks
             where locktype = 'advisory' and not granted and database =
               (select oid from pg_database where datname = current_database())`,
          );
          expect(waiting[0].count).toBe(parallel);
        },
        { timeout: 4000, interval: 20 },
      );
    } finally {
      // Ending the session releases the lock.
      await holder.end();
    }

    return results;
  }

  const accepted = (results: { ok: boolean }[]) =>
    results.filter((result) => result.ok).length;

  const total = async () =>
    (await rows()).reduce((sum, { costMicros }) => sum + costMicros, 0);

  it("accepts exactly the number that fits under the cap", async () => {
    // 4 fit exactly: the total may equal the cap.
    const results = await race(() => reserve(1000, "2026-03-09T12:00:00Z", 4000));

    expect(accepted(results)).toBe(4);
    expect(results.filter((result) => !result.ok)).toEqual(
      Array(6).fill(paused),
    );
    expect(await rows()).toEqual([row("2026-03-09", 4000)]);
  });

  it("does the same across two days of one month", async () => {
    // Around midnight, two requests can be dated on two days.
    const results = await race((index) =>
      reserve(
        1000,
        index % 2 === 0 ? "2026-03-09T23:59:59Z" : "2026-03-10T00:00:00Z",
        4500,
      ),
    );

    expect(accepted(results)).toBe(4);
    expect(await total()).toBe(4000);
  });
});
