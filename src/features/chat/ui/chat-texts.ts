// The fixed texts of the client (spec 10). The other texts that a visitor reads,
// such as an error or a `not_found` answer, come from the server.

import type { ChatSource } from "../chat-events";
import { conversationRetentionDays } from "../conversation-retention";

export const chatTexts = {
  /** Before the first question. The owner approved the words (ADR 0028). */
  storageNotice: `Your questions are sent to OpenAI to generate answers, stored for ${conversationRetentionDays} days and can be read by our team. Please don't share personal information.`,
  /** Each is answered by the documents of the demo. */
  suggestedQuestions: [
    "Can I return shoes I've already worn?",
    "How long does delivery take?",
    "What does the warranty cover?",
    "How do I reset my password?",
  ],
  questionLabel: "Your question",
  /** The name of the form, told when it takes the focus. */
  questionForm: "Ask a question",
  send: "Send",
  stop: "Stop",
  questionTooLong:
    "Your question is too long to send. Use 500 characters or fewer.",
  characterCount: (length: number, limit: number) => `${length} / ${limit}`,
  searching: "Searching the documents...",
  slowStart: "Waking up the demo. This can take a few seconds.",
  /** Under a `not_found` answer. The address is fictional. */
  supportPrompt: "You can ask our support team:",
  supportEmail: "support@northwind-outfitters.example",
  retry: "Try again",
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
  /** A citation as a screen reader is told it in a finished answer. */
  spokenCitation: (citationNumber: number) => `(source ${citationNumber})`,
  sourcePage: ({ page }: ChatSource) => `Page ${page}`,
  excerpt: "Excerpt",
  closeSource: "Close",
} as const;
