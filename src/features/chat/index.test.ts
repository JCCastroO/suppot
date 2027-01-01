import { describe, expect, it } from "vitest";

import * as publicApi from "./index";

describe("the public API of chat", () => {
  it("exports these values only", () => {
    expect(Object.keys(publicApi).sort()).toEqual([
      "ChatPanel",
      "ConversationList",
      "ConversationView",
      "UnansweredList",
      "answerPromptVersion",
      "deleteOldConversations",
      "findConversation",
      "listConversations",
      "listUnansweredQuestions",
      "maxQuestionLength",
      "openAnswer",
      "postMessage",
      "writeAnswer",
    ]);
  });
});
