// One conversation as the admin reads it (spec 12). All stored text is shown as
// plain text: React escapes it, and no Markdown is read.
import type {
  ConversationDetail,
  ConversationExchange,
  ConversationReply,
  SavedSource,
} from "../server/conversation-history";
import { UtcTime } from "./utc-time";

const outcomes: Record<ConversationReply["outcome"], string> = {
  answered: "Answered",
  not_found: "Not found",
  error: "Error",
};

/** Keeps the line breaks, and wraps text without spaces. */
const storedText = "whitespace-pre-wrap wrap-anywhere";

function Source({ source }: { source: SavedSource }) {
  const { citationNumber, documentName, page, excerpt, score } = source;

  return (
    <li className="flex flex-col gap-1 border-l-2 border-zinc-500 pl-3">
      <span className={`font-medium ${storedText}`}>
        [{citationNumber}] {documentName}
      </span>
      <div className="flex flex-wrap gap-x-4 text-sm">
        <span>Page {page}</span>
        <span>Similarity score {score.toFixed(3)}</span>
        {source.documentDeleted && (
          <strong className="font-semibold">Document deleted</strong>
        )}
      </div>
      <blockquote className={`text-sm ${storedText}`}>{excerpt}</blockquote>
    </li>
  );
}

function Reply({ reply }: { reply: ConversationReply }) {
  const { outcome, content, sources } = reply;

  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold">Reply</h3>
      <p className="text-sm">Outcome: {outcomes[outcome]}</p>
      {/* A failed or stopped answer has no text to show. */}
      {outcome !== "error" && <p className={storedText}>{content}</p>}
      {sources.length > 0 && (
        <ul aria-label="Sources" className="flex flex-col gap-3">
          {sources.map((source) => (
            <Source key={source.citationNumber} source={source} />
          ))}
        </ul>
      )}
    </div>
  );
}

type ExchangeProps = { exchange: ConversationExchange; number: number };

function Exchange({ exchange, number }: ExchangeProps) {
  const { question, createdAt, reply } = exchange;

  return (
    <li className="flex flex-col gap-2 rounded border border-zinc-500 p-3">
      <h2 className="text-lg font-semibold">Question {number}</h2>
      <p className="text-sm">
        <UtcTime date={createdAt} />
      </p>
      <p className={storedText}>{question}</p>
      {reply ? <Reply reply={reply} /> : <p>No reply</p>}
    </li>
  );
}

export function ConversationView({
  conversation,
}: {
  conversation: ConversationDetail;
}) {
  const { createdAt, exchanges } = conversation;

  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      <p>
        Started <UtcTime date={createdAt} />
      </p>
      <ol aria-label="Questions and replies" className="flex flex-col gap-4">
        {exchanges.map((exchange, index) => (
          <Exchange
            key={exchange.questionId}
            exchange={exchange}
            number={index + 1}
          />
        ))}
      </ol>
    </div>
  );
}
