import { z } from "zod";

// The whole PHC string, anchored at both ends: $ expansion and leftover \$
// escapes break it. Any cost parameters pass, because verification reads them
// from the hash. 22 and 43 characters are a 16-byte salt and a 32-byte hash.
const argon2idHash =
  /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]{22,}\$[A-Za-z0-9+/]{43,}$/;

export const adminPasswordSchema = z.object({
  /** Made by `npm run hash-password`. */
  ADMIN_PASSWORD_HASH: z.string().regex(argon2idHash),
});
