import { describe, expect, it } from "vitest";

import { clientIp } from "@/shared/lib/client-ip";

const forwarded = (value: string) =>
  clientIp(new Headers({ "x-forwarded-for": value }));

describe("clientIp", () => {
  it.each(["203.0.113.7", "0.0.0.0", "2001:db8::1", "::1", "::ffff:192.0.2.1"])(
    "returns the address %s",
    (address) => {
      expect(forwarded(address)).toBe(address);
    },
  );

  it.each([
    ["one forged value", "198.51.100.1, 203.0.113.7"],
    ["several forged values", "1.1.1.1,2.2.2.2, 2001:db8::9,203.0.113.7"],
    ["forged text", "unknown, <script>, 203.0.113.7"],
  ])("takes the last value and ignores %s", (_what, value) => {
    expect(forwarded(value)).toBe("203.0.113.7");
  });

  it("takes the last of several headers of that name", () => {
    const headers = new Headers();
    headers.append("x-forwarded-for", "198.51.100.1");
    headers.append("x-forwarded-for", "203.0.113.7");

    expect(clientIp(headers)).toBe("203.0.113.7");
  });

  it("trims the value", () => {
    expect(forwarded("198.51.100.1,    203.0.113.7  ")).toBe("203.0.113.7");
  });

  it("returns unknown without the header", () => {
    expect(clientIp(new Headers({ "x-real-ip": "203.0.113.7" }))).toBe(
      "unknown",
    );
  });

  it.each([
    "",
    "   ",
    "localhost",
    "203.0.113",
    "203.0.113.256",
    "203.0.113.7:443",
    "[2001:db8::1]",
    "2001:db8::g",
    // A valid earlier value does not replace a bad last one.
    "203.0.113.7,",
    "203.0.113.7, not-an-address",
  ])("returns unknown for %j", (value) => {
    expect(forwarded(value)).toBe("unknown");
  });
});
