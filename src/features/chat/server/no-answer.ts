// The word the model replies with when the excerpts do not contain the answer
// (spec 08, requirements 3 and 4).

export const noAnswer = "NO_ANSWER";

/** Whether a complete text of the model says that it has no answer. */
export function isNoAnswer(text: string): boolean {
  return text.trimStart().startsWith(noAnswer);
}

/**
 * For one stream: takes each delta and returns the text that can be shown now.
 * The first characters are held back while the text could still be
 * `NO_ANSWER`. When it differs, everything held is returned at once. A text
 * still held when the stream ends is not needed, because the final event
 * carries the whole content.
 */
export function createHoldBack(): (delta: string) => string {
  let held = "";
  let open = false;

  return (delta) => {
    if (open) return delta;

    held += delta;
    const start = held.trimStart();
    if (noAnswer.startsWith(start) || isNoAnswer(start)) return "";

    open = true;
    return held;
  };
}
