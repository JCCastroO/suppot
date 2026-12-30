import { z } from "zod";

// The whole PHC string, anchored at both ends: $ expansion and leftover \$
// escapes break it. Verification reads the cost parameters from the hash, so
// others than those of `npm run hash-password` pass, within these limits:
// - m, the memory, from 1,000 to 99,999 KiB. The least is enough for 99 lanes,
//   which need 8 KiB each. At the most, about 98 MiB, the 5 simultaneous
//   attempts of ADR 0016 fit in the 1 GiB of production.
// - t, the iterations, and p, the lanes, from 1 to 99.
// The salt is 16 bytes and the hash 32: exactly 22 and 43 characters. The last
// character of each carries unused bits, which must be zero.
const argon2idHash =
  /^\$argon2id\$v=19\$m=[1-9]\d{3,4},t=[1-9]\d?,p=[1-9]\d?\$[A-Za-z0-9+/]{21}[AQgw]\$[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/;

export const adminPasswordSchema = z.object({
  /** Made by `npm run hash-password`. */
  ADMIN_PASSWORD_HASH: z.string().regex(argon2idHash),
});
