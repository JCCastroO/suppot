import { expect, it } from "vitest";

// The tests of the dates labelled "UTC" only mean something in a time zone that
// is not UTC. The integration project has the same test.

it("runs in the fixed time zone of vitest.config.mts, not in UTC", () => {
  // Nepal, UTC+5:45 all year. No machine of the project is expected to be there.
  expect(new Date("2027-01-02T12:00:00Z").getTimezoneOffset()).toBe(-345);
});
