// The address of the client, for the limits that count per IP (ADR 0016).
import "server-only";
import { isIP } from "node:net";

/** One value for all requests whose address cannot be read. */
const unknownIp = "unknown";

/**
 * The last value of X-Forwarded-For, which the ingress adds. The client can
 * forge the ones before it. Never log the result.
 */
export function clientIp(headers: Headers): string {
  const last = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();

  return last && isIP(last) ? last : unknownIp;
}
