import { z } from "zod";

/**
 * Millionths of a dollar in a decimal amount such as "12.5". The two parts are
 * read as integers: as a decimal number, "8.2" times 1,000,000 is not exact.
 */
function toMicros(dollars: string): number {
  const [whole, fraction = ""] = dollars.split(".");

  return Number(whole) * 1_000_000 + Number(fraction.padEnd(6, "0"));
}

export const usageSchema = z
  .object({
    /** The most that a UTC month may cost. 0 pauses the demo (spec 09). */
    MONTHLY_COST_CAP_USD: z
      .string()
      .regex(/^\d+(\.\d{1,6})?$/)
      .default("3")
      .transform(toMicros)
      .refine(Number.isSafeInteger),
  })
  .transform((env) => ({ monthlyCostCapMicros: env.MONTHLY_COST_CAP_USD }));
