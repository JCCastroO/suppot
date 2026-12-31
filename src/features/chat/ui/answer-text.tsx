// The text of an answer (spec 10, requirements 3 and 7). The output of the model
// is untrusted: it is only ever rendered as text, never as HTML or Markdown.

import type { ChatSource } from "../chat-events";
import { writtenCitation } from "../citation-marker";
import { chatTexts } from "./chat-texts";

// The group keeps the numbers in the parts of `split`, at the odd positions.
const citations = new RegExp(writtenCitation);

type Props = {
  /** Only a finished answer has sources, so only it has buttons. */
  answer: { text: string; sources?: ChatSource[] };
  onSelectSource: (source: ChatSource) => void;
};

export function AnswerText({ answer, onSelectSource }: Props) {
  const parts = answer.text.split(citations).map((part, index) => {
    if (index % 2 === 0) return part;

    const source = answer.sources?.find(
      ({ citationNumber }) => citationNumber === Number(part),
    );
    if (!source) return `[${part}]`;

    return (
      <button
        key={index}
        type="button"
        aria-label={chatTexts.sourceLabel(source)}
        onClick={(event) => {
          // Not every browser focuses a button on a click, and the source panel
          // returns the focus to what had it.
          event.currentTarget.focus();
          onSelectSource(source);
        }}
      >
        [{part}]
      </button>
    );
  });

  return <p className="whitespace-pre-wrap">{parts}</p>;
}
