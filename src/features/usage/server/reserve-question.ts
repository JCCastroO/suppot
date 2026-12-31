// The reservation for one question of a visitor, before it is answered (spec 09).

import "server-only";
import { createHmac } from "node:crypto";

import { getUsageConfig } from "@/shared/config";
import { deriveKey } from "@/shared/lib/derive-key";
import type { Result } from "@/shared/lib/result";

import { countedAddress } from "./counted-address";
import { decideQuestion } from "./decide-reservation";
import { type CostEstimate, type Reservation, reserve } from "./reserve-cost";

/** Who asks. `ip` is the plain address from `clientIp`: it is hashed here. */
export type UsageSubjects = { visitorId: string; ip: string };

export type LimitErrorCode = "VISITOR_LIMIT" | "DEMO_PAUSED";

/** Only the HMAC of an address is stored (ADR 0004). */
const ipSubject = (ip: string) =>
  `ip:${createHmac("sha256", deriveKey("ip-hash"))
    .update(countedAddress(ip))
    .digest("hex")}`;

/** `reserveQuestion` with its clock and its limits, for tests. */
export async function reserveQuestionAt(
  { visitorId, ip }: UsageSubjects,
  estimate: CostEstimate,
  {
    now,
    monthlyCostCapMicros,
    visitorDailyLimit,
    ipDailyLimit,
  }: { now: Date } & ReturnType<typeof getUsageConfig>,
): Promise<Result<Reservation, LimitErrorCode>> {
  const subjects = [
    { subject: `visitor:${visitorId}`, limit: visitorDailyLimit },
    { subject: ipSubject(ip), limit: ipDailyLimit },
  ];

  return reserve(estimate, {
    now,
    countedSubjects: subjects.map(({ subject }) => subject),
    decide: ({ monthTotalMicros, estimateMicros, questions }) =>
      decideQuestion({
        monthTotalMicros,
        estimateMicros,
        capMicros: monthlyCostCapMicros,
        dailyCounts: subjects.map(({ limit }, index) => ({
          questions: questions[index],
          limit,
        })),
      }),
  });
}

/**
 * Reserves the estimated cost and counts one question for the visitor and for
 * the IP address. A refusal changes nothing. A database error is thrown: there
 * is then no reservation, and the question must not be answered.
 */
export async function reserveQuestion(
  subjects: UsageSubjects,
  estimate: CostEstimate,
): Promise<Result<Reservation, LimitErrorCode>> {
  return reserveQuestionAt(subjects, estimate, {
    now: new Date(),
    ...getUsageConfig(),
  });
}
