import { describe, expect, it } from "vitest";

import { countedAddress } from "./counted-address";

describe("the address that is counted", () => {
  it.each([
    "2001:db8:1:2::1",
    "2001:db8:1:2:ffff:ffff:ffff:ffff",
    "2001:0DB8:0001:0002:0000:0000:0000:0001",
    "2001:db8:1:2:0:0:192.0.2.1",
  ])("is the /64 network of %s", (ip) => {
    expect(countedAddress(ip)).toBe("2001:db8:1:2::/64");
  });

  it.each([
    ["2001:db8:1:3::1", "2001:db8:1:3::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["2001:db8:0:1::", "2001:db8:0:1::/64"],
    ["::1", "0:0:0:0::/64"],
    ["::", "0:0:0:0::/64"],
    ["fe80::", "fe80:0:0:0::/64"],
  ])("keeps the network of %s apart: %s", (ip, network) => {
    expect(countedAddress(ip)).toBe(network);
  });

  it.each(["192.0.2.1", "192.0.2.2"])("is the IPv4 address %s", (ip) => {
    expect(countedAddress(ip)).toBe(ip);
  });

  it.each([
    "::ffff:192.0.2.1",
    "::FFFF:c000:0201",
    "0:0:0:0:0:ffff:192.0.2.1",
  ])("counts %s as its IPv4 address", (ip) => {
    expect(countedAddress(ip)).toBe("192.0.2.1");
  });

  it.each([
    "unknown",
    // isIP accepts it, and a URL does not.
    "fe80::1%eth0",
    "example.com",
    "192.0.2.1:80",
    "",
  ])("is unknown for %j", (ip) => {
    expect(countedAddress(ip)).toBe("unknown");
  });
});
