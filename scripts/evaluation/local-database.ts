// The evaluation pays for its questions and writes conversations, so it runs
// against a local database only.

const localHosts = ["localhost", "127.0.0.1", "[::1]"];

/** `pg` connects to the `host` parameter instead of the host, when it is set. */
export function isLocalDatabaseUrl(url: string): boolean {
  const { hostname, searchParams } = new URL(url);

  return localHosts.includes(hostname) && !searchParams.has("host");
}
