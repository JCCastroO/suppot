import { z } from "zod";

// The whole PHC string, anchored at both ends: $ expansion and leftover \$
// escapes break it. Verification reads the cost parameters from the hash, so any
// usable ones pass: not zero, not absurdly large, and at least 8 KiB of memory
// per lane, as Argon2 requires.
// The salt is 16 bytes and the hash 32: exactly 22 and 43 characters. The last
// character of each carries unused bits, which must be zero.
const argon2idHash =
  /^\$argon2id\$v=19\$m=[1-9]\d{3,6},t=[1-9]\d?,p=[1-9]\d?\$[A-Za-z0-9+/]{21}[AQgw]\$[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/;

export const adminPasswordSchema = z.object({
  /** Made by `npm run hash-password`. */
  ADMIN_PASSWORD_HASH: z.string().regex(argon2idHash),
});
