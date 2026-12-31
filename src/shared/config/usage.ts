import { z } from "zod";

/**
 * Millionths of a dollar in a decimal amount such as "12.5". The two parts are
 * read as integers: as a decimal number, "8.2" times 1,000,000 is not exact.
 */
function toMicros(dollars: string): number {
  const [whole, fraction = ""] = dollars.split(".");

  return Number(whole) * 1_000_000 + Number(fraction.padEnd(6, "0"));
}

/** A positive whole number, such as a number of questions. */
const dailyLimit = (fallback: string) =>
  z
    .string()
    .regex(/^\d+$/)
    .default(fallback)
    .transform(Number)
    .pipe(z.number().int().positive());

export const usageSchema = z
  .object({
    /** The most that a UTC month may cost. 0 pauses the demo (spec 09). */
    MONTHLY_COST_CAP_USD: z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/)
      .default("3")
      .transform(toMicros)
      .refine(Number.isSafeInteger),
    /** Questions of one visitor in a UTC day. */
    VISITOR_DAILY_LIMIT: dailyLimit("20"),
    /** Questions of one IP address, or IPv6 /64 network, in a UTC day. */
    IP_DAILY_LIMIT: dailyLimit("60"),
  })
  .transform((env) => ({
    monthlyCostCapMicros: env.MONTHLY_COST_CAP_USD,
    visitorDailyLimit: env.VISITOR_DAILY_LIMIT,
    ipDailyLimit: env.IP_DAILY_LIMIT,
  }));
