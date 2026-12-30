// The limit of sign-in attempts per IP (ADR 0016), kept in memory. Everything
// here is synchronous, so no other request runs between a check and its change.
import "server-only";

const maxAttempts = 5;
/** How long a failure counts, and how long a block lasts. */
const windowMs = 15 * 60 * 1000;

type Entry = {
  running: number;
  /** When each recent failure happened, in milliseconds since the epoch. */
  failures: number[];
  blockedUntil: number;
};

// On globalThis, like the database pool: a production build may hold more than
// one copy of this module (ADR 0012).
const globalForAttempts = globalThis as typeof globalThis & {
  suppotLoginAttempts?: Map<string, Entry>;
};

/** The place of a running attempt. */
export type Place = {
  /** Counts a failure. The fifth recent one blocks the IP. */
  fail(): void;
  /** Forgets the failures of the IP, but not its running attempts. */
  clear(): void;
  /** Gives the place back. Call it once, however the attempt ended. */
  free(): void;
};

const isRecent = (failure: number, now: number) => now - failure < windowMs;

function removeExpired(entries: Map<string, Entry>, now: number): void {
  for (const [ip, entry] of entries) {
    entry.failures = entry.failures.filter((at) => isRecent(at, now));
    const inUse =
      entry.running > 0 ||
      entry.failures.length > 0 ||
      entry.blockedUntil > now;
    if (!inUse) entries.delete(ip);
  }
}

/** A place for one attempt, or nothing when the IP has none left. */
export function takePlace(ip: string): Place | undefined {
  const entries = (globalForAttempts.suppotLoginAttempts ??= new Map<string, Entry>());
  const now = Date.now();
  removeExpired(entries, now);

  const entry = entries.get(ip) ?? {
    running: 0,
    failures: [],
    blockedUntil: 0,
  };
  if (
    entry.blockedUntil > now ||
    entry.running + entry.failures.length >= maxAttempts
  ) {
    return undefined;
  }
  entry.running += 1;
  entries.set(ip, entry);

  return {
    fail() {
      const at = Date.now();
      entry.failures = entry.failures.filter((old) => isRecent(old, at));
      entry.failures.push(at);
      if (entry.failures.length >= maxAttempts) {
        entry.blockedUntil = at + windowMs;
      }
    },
    clear() {
      entry.failures = [];
    },
    free() {
      entry.running -= 1;
    },
  };
}
