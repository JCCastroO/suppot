// The questions that the documents could not answer, as the admin reads them
// (spec 12). A question is shown as plain text, and its reply not at all.
import type {
  Page,
  UnansweredQuestion,
} from "../server/conversation-history";
import { PageLinks } from "./page-links";
import { storedText } from "./stored-text";
import { UtcTime } from "./utc-time";

const listPath = "/admin/unanswered-questions";

function Row({ unanswered }: { unanswered: UnansweredQuestion }) {
  const { question, createdAt, conversationId } = unanswered;

  return (
    <li className="flex flex-col gap-1 rounded border border-zinc-500 p-3">
      <a
        href={`/admin/conversations/${conversationId}`}
        className={`font-medium underline ${storedText}`}
      >
        {question}
      </a>
      <p className="text-sm">
        <UtcTime date={createdAt} />
      </p>
    </li>
  );
}

type Props = {
  page: Page<UnansweredQuestion>;
  /** Whether the URL has a cursor, so that this may not be the newest page. */
  hasCursor: boolean;
};

export function UnansweredList({ page, hasCursor }: Props) {
  const { items, nextCursor } = page;

  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      {items.length > 0 ? (
        <ul aria-label="Unanswered questions" className="flex flex-col gap-3">
          {items.map((unanswered) => (
            <Row key={unanswered.questionId} unanswered={unanswered} />
          ))}
        </ul>
      ) : (
        <p>
          {hasCursor
            ? "There are no older unanswered questions."
            : "No unanswered questions. Questions that the documents could not answer will appear here."}
        </p>
      )}
      <PageLinks
        listPath={listPath}
        nextCursor={nextCursor}
        hasCursor={hasCursor}
      />
    </div>
  );
}
