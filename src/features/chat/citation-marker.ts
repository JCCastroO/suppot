// How a citation looks in the text of an answer. A number has at most 2 digits,
// so that "[2024]" stays ordinary text. The server and the browser read it, so
// this file is safe for the browser.

const number = String.raw`\d{1,2}`;
const numbers = String.raw`${number}(?:\s*,\s*${number})*`;

/** One marker: [1] or [1, 2]. */
const marker = String.raw`\[\s*${numbers}\s*\]`;

/** One marker, or several in a row: [1][2], [1] [2] or [1], [2]. */
export const markers = String.raw`${marker}(?:[ \t]*(?:,[ \t]*)?${marker})*`;

/** A marker that the text ends in the middle of, such as "[" or "[1, ". */
export const unfinishedMarker = String.raw`\[\s*(?:${numbers}\s*(?:,\s*)?)?$`;

/**
 * One citation as a checked answer writes it, `[n]`. The group holds the
 * number.
 */
export const writtenCitation = String.raw`\[(${number})\]`;
