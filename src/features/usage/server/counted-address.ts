// Which addresses share one daily limit (ADR 0022). No database access.

import { isIP } from "node:net";

/**
 * The same text for all addresses that count as one: an IPv4 address by itself,
 * an IPv6 address by its /64 network, and an IPv4 address written as IPv6 as
 * IPv4. Anything else is "unknown", the value of `clientIp` for such a request.
 */
export function countedAddress(ip: string): string {
  if (isIP(ip) === 4) return ip;
  // A URL has one spelling for all forms of an IPv6 address, and rejects some
  // that isIP accepts, such as one with a zone id.
  const url = `http://[${ip}]/`;
  if (isIP(ip) !== 6 || !URL.canParse(url)) return "unknown";

  // In brackets, in hexadecimal, with "::" for the longest run of zeros.
  const [head, tail] = new URL(url).hostname.slice(1, -1).split("::");
  const before = head ? head.split(":") : [];
  const after = tail ? tail.split(":") : [];
  const zeros = Array<string>(8 - before.length - after.length).fill("0");
  const groups = [...before, ...zeros, ...after];

  if (groups.slice(0, 6).join(":") === "0:0:0:0:0:ffff") {
    return groups
      .slice(6)
      .flatMap((group) => {
        const value = parseInt(group, 16);
        return [value >> 8, value & 0xff];
      })
      .join(".");
  }

  return `${groups.slice(0, 4).join(":")}::/64`;
}
