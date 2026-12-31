// The reservation of the worst-case cost of a call, before it is made (spec 09).

import { getUsageConfig } from "@/shared/config";
import { ok, type Result } from "@/shared/lib/result";

import { configuredCostInMicros } from "./configured-cost";
import type { TokenCounts } from "./cost";
import { decideReservation } from "./decide-reservation";
import { addReservation, type CountedUsage } from "./usage-repository";

/** The most tokens that the call can use (ADR 0023). */
export type CostEstimate = TokenCounts;

/** A cost that already counts. `date` is its UTC day, as YYYY-MM-DD. */
export type Reservation = { date: string; costMicros: number };

/** Reserves on the UTC day of `now`, if `decide` allows the estimate. */
export async function reserve<E extends string>(
  estimate: CostEstimate,
  {
    now,
    countedSubjects,
    decide,
  }: {
    now: Date;
    countedSubjects: string[];
    decide: (
      usage: CountedUsage & { estimateMicros: number },
    ) => Result<void, E>;
  },
): Promise<Result<Reservation, E>> {
  const date = now.toISOString().slice(0, 10);
  const costMicros = configuredCostInMicros(estimate);

  const added = await addReservation({
    date,
    costMicros,
    countedSubjects,
    decide: (usage) => decide({ ...usage, estimateMicros: costMicros }),
  });

  return added.ok ? ok({ date, costMicros }) : added;
}

/** `reserveCost` with its clock and its cap, for tests. */
export async function reserveCostAt(
  estimate: CostEstimate,
  { now, capMicros }: { now: Date; capMicros: number },
): Promise<Result<Reservation, "DEMO_PAUSED">> {
  return reserve(estimate, {
    now,
    countedSubjects: [],
    decide: ({ monthTotalMicros, estimateMicros }) =>
      decideReservation({ monthTotalMicros, estimateMicros, capMicros }),
  });
}

/**
 * Reserves the estimated cost under the monthly cap. A database error is thrown:
 * there is then no reservation, and the call must not be made.
 */
export async function reserveCost(
  estimate: CostEstimate,
): Promise<Result<Reservation, "DEMO_PAUSED">> {
  return reserveCostAt(estimate, {
    now: new Date(),
    capMicros: getUsageConfig().monthlyCostCapMicros,
  });
}
