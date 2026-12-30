// The only file that uses the tokenizer library (ADR 0014).

import {
  countTokens as countWithLibrary,
  setMergeCacheSize,
} from "gpt-tokenizer/encoding/cl100k_base";

// The library keeps the tokens of up to 100,000 pieces of text. A piece of a
// text without spaces can be thousands of characters long, so keep fewer.
setMergeCacheSize(1_000);

// Text that looks like a special token is part of a document like any other.
const asPlainText = { disallowedSpecial: new Set<string>() };

/** The tokens of a text as the embedding model counts them. */
export function countTokens(text: string): number {
  return countWithLibrary(text, asPlainText);
}
