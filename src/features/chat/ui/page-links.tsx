// The links of a list that is paged by a cursor (spec 12). Plain links, as on
// all admin pages. `next/link` would also stop the scripts, which load this
// feature with React's server build (ADR 0026).

type Props = {
  /** The URL path of the newest page. */
  listPath: string;
  nextCursor: string | null;
  /** Whether the URL has a cursor, so that this may not be the newest page. */
  hasCursor: boolean;
};

export function PageLinks({ listPath, nextCursor, hasCursor }: Props) {
  if (!hasCursor && nextCursor === null) return null;

  return (
    <nav aria-label="Pages" className="flex gap-4">
      {hasCursor && (
        <a href={listPath} className="underline">
          Newest
        </a>
      )}
      {nextCursor !== null && (
        <a
          href={`${listPath}?cursor=${encodeURIComponent(nextCursor)}`}
          className="underline"
        >
          Next
        </a>
      )}
    </nav>
  );
}
