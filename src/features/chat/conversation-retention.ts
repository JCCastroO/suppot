// How long a conversation is kept (ADR 0028). The deletion and the notice of the
// chat page are both made from it, so this file is safe for the browser. It is a
// constant, not a setting: the deletion must not differ from what the page says.

/** Days of 24 hours, counted from the first question. */
export const conversationRetentionDays = 90;
