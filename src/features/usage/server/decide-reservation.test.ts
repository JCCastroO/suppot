import { describe, expect, it } from "vitest";

import { decideReservation } from "./decide-reservation";

const allowed = { ok: true, value: undefined };
const paused = {
  ok: false,
  error: {
    code: "DEMO_PAUSED",
    message:
      "The demo has reached its monthly budget. It will be back next month.",
  },
};

const decide = (
  monthTotalMicros: number,
  estimateMicros: number,
  capMicros: number,
) => decideReservation({ monthTotalMicros, estimateMicros, capMicros });

describe("the decision about a reservation", () => {
  it("allows a total below the cap", () => {
    expect(decide(10, 5, 100)).toEqual(allowed);
  });

  it("allows a total exactly equal to the cap", () => {
    expect(decide(95, 5, 100)).toEqual(allowed);
  });

  it("refuses a total above the cap", () => {
    expect(decide(96, 5, 100)).toEqual(paused);
  });

  it("refuses every paid call with a cap of 0", () => {
    expect(decide(0, 1, 0)).toEqual(paused);
  });

  it("refuses when the month has already passed the cap", () => {
    expect(decide(101, 0, 100)).toEqual(paused);
  });
});
