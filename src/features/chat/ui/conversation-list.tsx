// The list of conversations of the admin (spec 12).
import type {
  ConversationSummary,
  Page,
} from "../server/conversation-history";
import { UtcTime } from "./utc-time";

// Plain links, as on all admin pages. `next/link` would also stop the scripts,
// which load this feature with React's server build (ADR 0026).
const listPath = "/admin/conversations";

function Row({ conversation }: { conversation: ConversationSummary }) {
  const { id, firstQuestion, createdAt, questionCount, hasNotFound } =
    conversation;

  return (
    <li className="flex flex-col gap-1 rounded border border-zinc-500 p-3">
      <a href={`${listPath}/${id}`} className="truncate font-medium underline">
        {firstQuestion}
      </a>
      <div className="flex flex-wrap gap-x-4 text-sm">
        <UtcTime date={createdAt} />
        <span>
          {questionCount} {questionCount === 1 ? "question" : "questions"}
        </span>
        {hasNotFound && (
          <strong className="font-semibold">Has an unanswered question</strong>
        )}
      </div>
    </li>
  );
}

type Props = {
  page: Page<ConversationSummary>;
  /** Whether the URL has a cursor, so that this may not be the newest page. */
  hasCursor: boolean;
};

export function ConversationList({ page, hasCursor }: Props) {
  const { items, nextCursor } = page;

  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      {items.length > 0 ? (
        <ul aria-label="Conversations" className="flex flex-col gap-3">
          {items.map((conversation) => (
            <Row key={conversation.id} conversation={conversation} />
          ))}
        </ul>
      ) : (
        <p>
          {hasCursor
            ? "There are no older conversations."
            : "No conversations yet. They appear here after customers ask questions."}
        </p>
      )}
      {(hasCursor || nextCursor !== null) && (
        <nav aria-label="Pages" className="flex gap-4">
          {hasCursor && (
            // eslint-disable-next-line @next/next/no-html-link-for-pages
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
      )}
    </div>
  );
}
