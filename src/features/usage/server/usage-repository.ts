// The global rows of usage_daily, which hold the cost and the tokens (ADR 0022).

import { and, eq, gte, lt, sql } from "drizzle-orm";

import { getDb } from "@/shared/db/client";
import { usageDaily } from "@/shared/db/schema";
import type { Result } from "@/shared/lib/result";

import { decideReservation } from "./decide-reservation";

/** The one advisory lock that every check of a limit takes (ADR 0022). */
export const usageLockKey = 0x75736167;

const globalSubject = "global";

const isGlobalRowOf = (date: string) =>
  and(eq(usageDaily.date, date), eq(usageDaily.subject, globalSubject));

/**
 * Adds a cost to the global row of `date`, if the month still has room for it.
 * Simultaneous calls wait for each other, for at most 5 seconds.
 */
export async function addReservedCost({
  date,
  costMicros,
  capMicros,
}: {
  date: string;
  costMicros: number;
  capMicros: number;
}): Promise<Result<void, "DEMO_PAUSED">> {
  const monthStart = `${date.slice(0, 7)}-01`;

  // Only `tx` in here: waiting requests can hold every connection of the pool.
  return getDb().transaction(
    async (tx) => {
      await tx.execute(sql`set local lock_timeout = '5s'`);
      // Alone in its statement: in read committed, a sum in the same one would
      // not see what was committed while it waited.
      await tx.execute(sql`select pg_advisory_xact_lock(${usageLockKey})`);
      const [month] = await tx
        // A string from the driver (ADR 0011).
        .select({
          total: sql<string>`coalesce(sum(${usageDaily.costMicros}), 0)`,
        })
        .from(usageDaily)
        .where(
          and(
            eq(usageDaily.subject, globalSubject),
            gte(usageDaily.date, monthStart),
            lt(usageDaily.date, sql`${monthStart}::date + interval '1 month'`),
          ),
        );

      const decision = decideReservation({
        monthTotalMicros: Number(month.total),
        estimateMicros: costMicros,
        capMicros,
      });
      if (!decision.ok) return decision;

      await tx
        .insert(usageDaily)
        .values({ date, subject: globalSubject, costMicros })
        .onConflictDoUpdate({
          target: [usageDaily.date, usageDaily.subject],
          set: { costMicros: sql`${usageDaily.costMicros} + ${costMicros}` },
        });

      return decision;
    },
    { isolationLevel: "read committed" },
  );
}

/**
 * Corrects the cost of the global row of `date` and adds the tokens, in one
 * statement. False if there is no such row.
 */
export async function correctGlobalRow(
  date: string,
  {
    costDifferenceMicros,
    inputTokens,
    outputTokens,
  }: {
    costDifferenceMicros: number;
    inputTokens: number;
    outputTokens: number;
  },
): Promise<boolean> {
  const updated = await getDb()
    .update(usageDaily)
    .set({
      costMicros: sql`${usageDaily.costMicros} + ${costDifferenceMicros}`,
      inputTokens: sql`${usageDaily.inputTokens} + ${inputTokens}`,
      outputTokens: sql`${usageDaily.outputTokens} + ${outputTokens}`,
    })
    .where(isGlobalRowOf(date))
    .returning({ date: usageDaily.date });

  return updated.length > 0;
}
