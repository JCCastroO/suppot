// One key per purpose, derived from SESSION_SECRET (ADR 0004).
import "server-only";
import { hkdfSync } from "node:crypto";

import { getSessionConfig } from "@/shared/config";

export type KeyLabel = "visitor-cookie" | "ip-hash";

/** 32 bytes of HKDF-SHA256, with no salt and the label as info. */
export function deriveKey(label: KeyLabel): Buffer {
  const { SESSION_SECRET } = getSessionConfig();

  return Buffer.from(hkdfSync("sha256", SESSION_SECRET, "", label, 32));
}
