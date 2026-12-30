/** Shown after a 401 to a request of the admin, instead of a redirect. */
export function SessionEnded() {
  return (
    <p role="alert">
      {/* A full load, which also drops the pages kept in memory. */}
      Your session ended.{" "}
      <a href="/admin/login" className="underline">
        Sign in again.
      </a>
    </p>
  );
}
