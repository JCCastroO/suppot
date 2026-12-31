import { describe, expect, it } from "vitest";

import { decideQuestion, decideReservation } from "./decide-reservation";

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

const limitReached = {
  ok: false,
  error: {
    code: "VISITOR_LIMIT",
    message: "You've reached today's question limit. Come back tomorrow.",
  },
};

describe("the decision about a question", () => {
  const question = (
    visitorQuestions: number,
    ipQuestions: number,
    monthTotalMicros = 0,
  ) =>
    decideQuestion({
      monthTotalMicros,
      estimateMicros: 5,
      capMicros: 100,
      dailyCounts: [
        { questions: visitorQuestions, limit: 20 },
        { questions: ipQuestions, limit: 60 },
      ],
    });

  it("allows the last question of both limits", () => {
    expect(question(19, 59, 95)).toEqual(allowed);
  });

  it.each([
    [20, 0],
    [0, 60],
    [25, 0],
  ])("refuses with %i of the visitor and %i of the IP", (visitor, ip) => {
    expect(question(visitor, ip)).toEqual(limitReached);
  });

  it("checks the cap before the daily limits", () => {
    expect(question(20, 60, 96)).toEqual(paused);
  });
});
