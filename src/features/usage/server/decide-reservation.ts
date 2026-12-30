// Whether a cost still fits in the month (ADR 0022). No database access.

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
