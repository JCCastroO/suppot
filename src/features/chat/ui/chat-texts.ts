// The fixed texts of the client (spec 10). The other texts that a visitor reads,
// such as an error or a `not_found` answer, come from the server.

import type { ChatSource } from "../chat-events";

export const chatTexts = {
  searching: "Searching the documents...",
  slowStart: "Waking up the demo. This can take a few seconds.",
  stopped: "Stopped",
  connectionLost: "Connection lost. This answer is incomplete.",
  conversationExpired:
    "This conversation has expired. Try again to start a new one.",
  generalFailure: "Something went wrong. Try again.",
  /** As the server's `BOT_CHECK_FAILED` (spec 09), for a token never had. */
  botCheckFailed:
    "We couldn't verify your request. Reload the page and try again.",
  /** The accessible name of a citation button. */
  sourceLabel: ({ citationNumber, documentName, page }: ChatSource) =>
    `Source ${citationNumber}: ${documentName}, page ${page}`,
  sourcePage: ({ page }: ChatSource) => `Page ${page}`,
  excerpt: "Excerpt",
  closeSource: "Close",
} as const;
