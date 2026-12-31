// The rows of usage_daily (ADR 0022). The global row of a day holds the cost and
// the tokens, and the row of a visitor or an IP address holds its questions.

import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";

import { getDb } from "@/shared/db/client";
import { usageDaily } from "@/shared/db/schema";
import type { Result } from "@/shared/lib/result";

/** The one advisory lock that every check of a limit takes (ADR 0022). */
export const usageLockKey = 0x75736167;

const globalSubject = "global";

const isGlobalRowOf = (date: string) =>
  and(eq(usageDaily.date, date), eq(usageDaily.subject, globalSubject));

/** What is already counted when a reservation is decided. */
export type CountedUsage = {
  /** The cost of the month of the reservation. */
  monthTotalMicros: number;
  /** Today's questions of each counted subject, in the order given. */
  questions: number[];
};

/**
 * If `decide` allows it, adds the cost to the global row of `date` and one
 * question to the row of each counted subject. Simultaneous calls wait for each
 * other, for at most 5 seconds.
 */
export async function addReservation<E extends string>({
  date,
  costMicros,
  countedSubjects,
  decide,
}: {
  date: string;
  costMicros: number;
  countedSubjects: string[];
  decide: (usage: CountedUsage) => Result<void, E>;
}): Promise<Result<void, E>> {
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
      const counted =
        countedSubjects.length === 0
          ? []
          : await tx
              .select({
                subject: usageDaily.subject,
                questions: usageDaily.questions,
              })
              .from(usageDaily)
              .where(
                and(
                  eq(usageDaily.date, date),
                  inArray(usageDaily.subject, countedSubjects),
                ),
              );

      const decision = decide({
        monthTotalMicros: Number(month.total),
        questions: countedSubjects.map(
          (subject) =>
            counted.find((row) => row.subject === subject)?.questions ?? 0,
        ),
      });
      if (!decision.ok) return decision;

      await tx
        .insert(usageDaily)
        .values([
          { date, subject: globalSubject, costMicros },
          ...countedSubjects.map((subject) => ({
            date,
            subject,
            questions: 1,
          })),
        ])
        // `excluded` is the row proposed for insert: its values are added.
        .onConflictDoUpdate({
          target: [usageDaily.date, usageDaily.subject],
          set: {
            questions: sql`${usageDaily.questions} + excluded.questions`,
            costMicros: sql`${usageDaily.costMicros} + excluded.cost_micros`,
          },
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
