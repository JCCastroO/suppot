// The correction of a reservation with what the call really used (spec 09).

import { logger } from "@/shared/lib/logger";

import { configuredCostInMicros } from "./configured-cost";
import type { TokenCounts } from "./cost";
import type { Reservation } from "./reserve-cost";
import { correctGlobalRow } from "./usage-repository";

/** The tokens that the call used. */
export type ActualUsage = TokenCounts;

/**
 * Replaces the reserved cost with the real one. Call it once per reservation.
 * It never rejects: after a failure, the reserved cost stays.
 */
export async function settleUsage(
  { date, costMicros: reservedMicros }: Reservation,
  usage: ActualUsage,
): Promise<void> {
  const fields = { date, reservedMicros };

  try {
    const costMicros = configuredCostInMicros(usage);
    const found = await correctGlobalRow(date, {
      costDifferenceMicros: costMicros - reservedMicros,
      // Embedding and answer input together (ADR 0022).
      inputTokens: usage.embeddingTokens + (usage.inputTokens ?? 0),
      outputTokens: usage.outputTokens ?? 0,
    });

    if (!found) {
      logger.error(
        { ...fields, costMicros },
        "No usage row for the reservation",
      );
    } else if (costMicros > reservedMicros) {
      logger.warn(
        { ...fields, costMicros },
        "The real cost is above the reserved one",
      );
    }
  } catch (error) {
    logger.error(
      { ...fields, err: error },
      "The usage could not be settled",
    );
  }
}
