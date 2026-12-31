import { createHmac, randomUUID } from "node:crypto";
import { asc, sql } from "drizzle-orm";
import { Client } from "pg";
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
import { deriveKey } from "@/shared/lib/derive-key";
import { logger } from "@/shared/lib/logger";

import { fakeAdminEnv } from "../../../../tests/support/admin-env";
import { createTestDatabase } from "../../../../tests/support/database";
import { closePool } from "../../../../tests/support/pool";
import { reserveQuestion, settleUsage } from "../index";
import { usageLockKey } from "./usage-repository";

// Questions reserved against a real database, with the default limits and cap
// (ADR 0022).

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("AI_PROVIDER", "fake");
  vi.stubEnv("SESSION_SECRET", fakeAdminEnv.SESSION_SECRET);
  vi.stubEnv("MONTHLY_COST_CAP_USD", "");
  vi.stubEnv("VISITOR_DAILY_LIMIT", "");
  vi.stubEnv("IP_DAILY_LIMIT", "");
});

const noon = "2026-03-09T12:00:00.000Z";
const today = "2026-03-09";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(noon));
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

/** The default cap, 3 dollars. */
const cap = 3_000_000;

const accepted = (date = today) => ({
  ok: true,
  value: { date, costMicros: 10 },
});

const limitReached = {
  ok: false,
  error: {
    code: "VISITOR_LIMIT",
    message: "You've reached today's question limit. Come back tomorrow.",
  },
};

const paused = {
  ok: false,
  error: {
    code: "DEMO_PAUSED",
    message:
      "The demo has reached its monthly budget. It will be back next month.",
  },
};

const address = "203.0.113.7";

const ask = (visitorId: string = randomUUID(), ip = address) =>
  reserveQuestion({ visitorId, ip }, estimateOf(10));

async function askTimes(times: number, visitorId?: string, ip?: string) {
  const results = [];
  for (let count = 0; count < times; count++) {
    results.push(await ask(visitorId, ip));
  }
  return results;
}

const rows = () =>
  getDb()
    .select()
    .from(usageDaily)
    .orderBy(asc(usageDaily.date), asc(usageDaily.subject));

const row = (
  subject: string,
  { questions = 0, costMicros = 0, date = today } = {},
) => ({
  date,
  subject,
  questions,
  inputTokens: 0,
  outputTokens: 0,
  costMicros,
});

const ipSubject = (counted: string) =>
  `ip:${createHmac("sha256", deriveKey("ip-hash")).update(counted).digest("hex")}`;

const rowsOf = async (prefix: string) =>
  (await rows()).filter(({ subject }) => subject.startsWith(prefix));

const questionsByIp = async () =>
  (await rowsOf("ip:")).map(({ questions }) => questions);

describe("reserveQuestion", () => {
  it("counts a question for the visitor and the IP, and its cost on global", async () => {
    const visitor = randomUUID();

    await expect(ask(visitor)).resolves.toEqual(accepted());
    await expect(ask(visitor)).resolves.toEqual(accepted());

    expect(await rows()).toEqual([
      row("global", { costMicros: 20 }),
      row(ipSubject(address), { questions: 2 }),
      row(`visitor:${visitor}`, { questions: 2 }),
    ]);
  });

  it("gives a reservation that settleUsage corrects on the global row", async () => {
    const reserved = await ask("example");
    if (!reserved.ok) throw new Error("The reservation was refused");
    const counts = [...(await rowsOf("ip:")), ...(await rowsOf("visitor:"))];

    await settleUsage(reserved.value, { embeddingTokens: 50 });

    expect(await rowsOf("global")).toEqual([
      { ...row("global", { costMicros: 1 }), inputTokens: 50 },
    ]);
    expect([
      ...(await rowsOf("ip:")),
      ...(await rowsOf("visitor:")),
    ]).toEqual(counts);
  });

  it("accepts question 20 of a visitor, and refuses question 21", async () => {
    const visitor = randomUUID();

    const results = await askTimes(20, visitor);
    expect(results).toEqual(Array(20).fill(accepted()));
    const before = await rows();

    await expect(ask(visitor)).resolves.toEqual(limitReached);

    expect(await rows()).toEqual(before);
    // Another visitor on the same address is not affected.
    await expect(ask()).resolves.toEqual(accepted());
  });

  it("refuses the 61st question of an IP, each with another visitor", async () => {
    const results = await askTimes(60);
    expect(results).toEqual(Array(60).fill(accepted()));
    const before = await rows();

    await expect(ask()).resolves.toEqual(limitReached);

    // No row for the new visitor, and no cost.
    expect(await rows()).toEqual(before);
  });

  it("does not use the visitor's count when the IP is refused", async () => {
    const visitor = randomUUID();
    await ask(visitor, "198.51.100.1");
    await getDb()
      .insert(usageDaily)
      .values(row(ipSubject(address), { questions: 60 }));
    const before = await rows();

    await expect(ask(visitor)).resolves.toEqual(limitReached);

    expect(await rows()).toEqual(before);
  });

  it("uses no question when the cap has no room", async () => {
    await getDb()
      .insert(usageDaily)
      .values(
        row("global", { costMicros: cap - 9, date: "2026-03-01" }),
      );
    const before = await rows();

    await expect(ask()).resolves.toEqual(paused);

    expect(await rows()).toEqual(before);
  });

  it("accepts an estimate that reaches the cap exactly", async () => {
    await getDb()
      .insert(usageDaily)
      .values(row("global", { costMicros: cap - 10 }));

    await expect(ask()).resolves.toEqual(accepted());
  });

  it("returns DEMO_PAUSED when a daily limit is reached too", async () => {
    await getDb()
      .insert(usageDaily)
      .values([
        row("global", { costMicros: cap }),
        row("visitor:example", { questions: 20 }),
        row(ipSubject(address), { questions: 60 }),
      ]);
    const before = await rows();

    await expect(ask("example")).resolves.toEqual(paused);

    expect(await rows()).toEqual(before);
  });

  it.each<[string, number, () => string]>([
    ["visitor", 20, () => "example"],
    ["IP", 60, randomUUID],
  ])(
    "restarts the %s count at 00:00 UTC",
    async (_, limit, visitor) => {
      vi.setSystemTime(new Date("2026-03-09T23:59:59.999Z"));
      for (let count = 0; count < limit; count++) {
        await expect(ask(visitor())).resolves.toEqual(accepted());
      }
      await expect(ask(visitor())).resolves.toEqual(limitReached);

      vi.setSystemTime(new Date("2026-03-10T00:00:00.000Z"));

      await expect(ask(visitor())).resolves.toEqual(accepted("2026-03-10"));
    },
  );
});

describe("the IP address", () => {
  it("shares one count within an IPv6 /64, however it is written", async () => {
    await ask(undefined, "2001:db8:1:2::1");
    await ask(undefined, "2001:0DB8:0001:0002:0000:0000:0000:0002");
    await ask(undefined, "2001:db8:1:2:ffff:ffff:ffff:ffff");

    expect(await questionsByIp()).toEqual([3]);
  });

  it("counts two /64 networks apart", async () => {
    await ask(undefined, "2001:db8:1:2::1");
    await ask(undefined, "2001:db8:1:3::1");

    expect(await questionsByIp()).toEqual([1, 1]);
  });

  it("counts each IPv4 address apart", async () => {
    await ask(undefined, "192.0.2.1");
    await ask(undefined, "192.0.2.2");

    expect(await questionsByIp()).toEqual([1, 1]);
  });

  it("counts ::ffff:192.0.2.1 as 192.0.2.1", async () => {
    await ask(undefined, "192.0.2.1");
    await ask(undefined, "::ffff:192.0.2.1");

    expect(await questionsByIp()).toEqual([2]);
  });

  it("is one shared subject when unknown", async () => {
    await askTimes(60, undefined, "unknown");

    await expect(ask(undefined, "unknown")).resolves.toEqual(limitReached);
    expect(await rowsOf("ip:")).toEqual([
      row(ipSubject("unknown"), { questions: 60 }),
    ]);
  });

  it("is stored only as an HMAC", async () => {
    await ask(undefined, "203.0.113.7");
    await ask(undefined, "2001:db8:1:2::abcd");
    await ask(undefined, "::ffff:192.0.2.1");

    const stored = await rows();

    for (const { subject } of stored) {
      expect(subject).toMatch(/^(global|visitor:[0-9a-f-]{36}|ip:[0-9a-f]{64})$/);
    }
    expect(JSON.stringify(stored)).not.toMatch(
      /203\.0\.113|2001:|db8:|abcd::|192\.0\.2|::ffff/,
    );
    expect((await rowsOf("ip:")).map(({ subject }) => subject).sort()).toEqual(
      ["203.0.113.7", "2001:db8:1:2::/64", "192.0.2.1"].map(ipSubject).sort(),
    );
  });
});

describe("the log and the errors", () => {
  /** Everything written to the output, by the logger or by anything else. */
  function captureOutput() {
    let output = "";
    const capture = (chunk: unknown) => {
      output += String(chunk);
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...values) => {
        output += values.join(" ");
      });
    }
    return () => output;
  }

  it("has no line with the IP, its hash or the visitor id", async () => {
    const output = captureOutput();
    const visitor = randomUUID();
    const hash = ipSubject(address).slice("ip:".length);

    await askTimes(21, visitor);
    await getDb().execute(sql`alter table usage_daily rename to usage_away`);
    try {
      // The error holds the parameters of the query. The logger drops them.
      await ask(visitor).catch((error: unknown) =>
        logger.error({ err: error }),
      );
    } finally {
      await getDb().execute(sql`alter table usage_away rename to usage_daily`);
    }

    // Only the line of the caller: the feature itself logs nothing.
    expect(output().trim().split("\n")).toHaveLength(1);
    expect(output()).toContain('"level":50');
    expect(output()).not.toContain(address);
    expect(output()).not.toContain(hash);
    expect(output()).not.toContain(visitor);
  });

  it("throws a database error, and returns no reservation", async () => {
    await getDb().execute(sql`alter table usage_daily rename to usage_away`);

    try {
      await expect(ask()).rejects.toMatchObject({
        // undefined_table
        cause: { code: "42P01" },
      });
    } finally {
      await getDb().execute(sql`alter table usage_away rename to usage_daily`);
    }
  });

  it("writes no row when the upsert fails", async () => {
    await getDb().execute(
      sql`alter table usage_daily add constraint no_question check (questions = 0)`,
    );

    try {
      await expect(ask()).rejects.toMatchObject({
        // check_violation
        cause: { code: "23514" },
      });
      expect(await rows()).toEqual([]);
    } finally {
      await getDb().execute(
        sql`alter table usage_daily drop constraint no_question`,
      );
    }
  });
});

describe("parallel questions", () => {
  /** The connections of the pool: so many can wait for the lock at once. */
  const poolSize = 10;

  /**
   * Starts all the questions, and lets them go only when every connection of
   * the pool waits for the lock.
   */
  async function race(
    parallel: number,
    start: () => ReturnType<typeof ask>,
  ) {
    const holder = new Client({ connectionString: database.url });
    await holder.connect();
    let results: Promise<Awaited<ReturnType<typeof ask>>[]>;

    try {
      await holder.query("select pg_advisory_lock($1)", [usageLockKey]);
      results = Promise.all(Array.from({ length: parallel }, start));
      // Handled below. Without this, a failure here would also be unhandled.
      results.catch(() => {});

      // Date is faked, so the time is counted here.
      await vi.waitFor(
        async () => {
          const { rows: waiting } = await holder.query(
            `select count(distinct pid)::int as count from pg_locks
             where locktype = 'advisory' and not granted and database =
               (select oid from pg_database where datname = current_database())`,
          );
          expect(waiting[0].count).toBe(poolSize);
        },
        { timeout: 4000, interval: 20 },
      );
    } finally {
      // Ending the session releases the lock.
      await holder.end();
    }

    return results;
  }

  const count = (results: { ok: boolean }[]) =>
    results.filter((result) => result.ok).length;

  it("allows exactly 20 of 30 calls of one new visitor", async () => {
    const visitor = randomUUID();

    const results = await race(30, () => ask(visitor));

    expect(count(results)).toBe(20);
    expect(results.filter((result) => !result.ok)).toEqual(
      Array(10).fill(limitReached),
    );
    expect(await rows()).toEqual([
      row("global", { costMicros: 200 }),
      row(ipSubject(address), { questions: 20 }),
      row(`visitor:${visitor}`, { questions: 20 }),
    ]);
  });

  it("allows exactly 60 of 75 visitors on one IP", async () => {
    const results = await race(75, () => ask());

    expect(count(results)).toBe(60);
    expect(await rowsOf("global")).toEqual([
      row("global", { costMicros: 600 }),
    ]);
    expect(await questionsByIp()).toEqual([60]);
    expect(await rowsOf("visitor:")).toHaveLength(60);
  });
});
