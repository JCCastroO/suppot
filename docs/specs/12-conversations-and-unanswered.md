# Stage 12: Conversations and unanswered questions

## Goal

The admin can see what customers ask, why an answer was given and what is missing from the documents.

**Depends on:** 06, 08

## Scope

**In:** conversation list and detail, unanswered questions.

**Out:** charts, export, search, grouping similar questions, marking as resolved.

## Requirements

1. The conversation list must show the first question, date, number of questions, and whether any had no answer.
2. The detail must show messages in order, with the outcome and the sources saved at that time.
3. Each source must show document, page, excerpt and similarity score.
4. A source whose document was deleted must still show its excerpt, with the label "Document deleted".
5. The unanswered page must list the question and date, newest first, with a link to the conversation.
6. Lists must be paginated on the server, 25 per page, using a cursor.
7. Visitor ids and IP hashes must not appear in the UI.

## Pages

| Path | Content |
|---|---|
| `/admin/conversations` | List |
| `/admin/conversations/{id}` | Detail |
| `/admin/unanswered-questions` | Questions with outcome `not_found` |

Pages read data through the chat feature's public API in Server Components. No extra REST endpoint is needed.

## Acceptance criteria

- [ ] A new chat appears in the list after a reload.
- [ ] A `not_found` question appears on the unanswered page, with the question and not the reply.
- [ ] Deleting a document keeps old sources readable.
- [ ] New conversations do not cause repeated or skipped rows while paging.
- [ ] Both pages have an empty state that explains what will appear.
- [ ] All pages redirect when signed out.

## Tests

- Cursor pagination with equal timestamps.
- The unanswered query pairs each reply with the right question.
- Deleted document case.

## Suggested PRs

1. Queries and tests.
2. Conversation pages.
3. Unanswered page.

## Watch out for

- The outcome is stored on the assistant message, but the page must show the user message before it.
- Load the counts in one query, not one query per conversation.
