// Whether a reservation is allowed (ADR 0022). No database access.

import { err, ok, type Result } from "@/shared/lib/result";

/** A total exactly equal to the cap is allowed. */
export function decideReservation({
  monthTotalMicros,
  estimateMicros,
  capMicros,
}: {
  monthTotalMicros: number;
  estimateMicros: number;
  capMicros: number;
}): Result<void, "DEMO_PAUSED"> {
  if (monthTotalMicros + estimateMicros > capMicros) {
    return err(
      "DEMO_PAUSED",
      "The demo has reached its monthly budget. It will be back next month.",
    );
  }

  return ok(undefined);
}

/** The questions of one subject today, and the most it may ask. */
export type DailyCount = { questions: number; limit: number };

/** The cap first, then the daily limits: one already reached refuses. */
export function decideQuestion({
  dailyCounts,
  ...cost
}: Parameters<typeof decideReservation>[0] & {
  dailyCounts: DailyCount[];
}): Result<void, "DEMO_PAUSED" | "VISITOR_LIMIT"> {
  const underCap = decideReservation(cost);
  if (!underCap.ok) return underCap;

  if (dailyCounts.some(({ questions, limit }) => questions >= limit)) {
    return err(
      "VISITOR_LIMIT",
      "You've reached today's question limit. Come back tomorrow.",
    );
  }

  return underCap;
}
