# Stage 10: Chat interface

## Goal

A visitor understands the product in seconds, asks a question and can check where the answer came from.

**Depends on:** 08, 09, and the approved design

## Scope

**In:** public chat page, source panel, all states, mobile layout.

**Out:** embeddable widget, conversation history across visits, file upload by visitors.

## Requirements

1. The page must show one intro line, 4 suggested questions and the input.
2. Text must appear as it arrives. The `done` content replaces it.
3. Citations must be buttons that open the source panel with document, page and excerpt.
4. "I don't know" must look calm and helpful, not like an error.
5. On mobile, the source panel must be a bottom sheet.
6. A failed question must keep its text and offer a retry.
7. Model output must be rendered as text or safe Markdown. Raw HTML and images are never rendered.
8. The page must say that it is a demo with fictional data and ask visitors not to share personal information.
9. Only interactive parts may be Client Components.

## States

| State | Behavior |
|---|---|
| Empty | Intro and suggested questions |
| Searching | "Searching the documents..." |
| Slow start | After 3 seconds: "Waking up the demo. This can take a few seconds." |
| Streaming | Text appears; stop button visible |
| Answered | Text with citations |
| Not found | "I couldn't find this in the help documents." plus a fictional support contact |
| Limit reached | Input disabled, with the reason |
| Connection lost | Partial text marked as incomplete, with retry |

## Accessibility

- Everything works with the keyboard, with visible focus.
- The panel moves focus inside when opened, closes with Escape and returns focus to the citation.
- Finished answers are announced once by screen readers, not word by word.
- Contrast meets WCAG AA. Animations respect reduced motion.

## Acceptance criteria

- [ ] All 8 states can be seen and match the design.
- [ ] Works at 390 px and 1440 px without horizontal scrolling.
- [ ] Each citation opens its own source.
- [ ] A `<script>` or image in the model's output is not rendered.
- [ ] Enter sends, Shift+Enter adds a line, and double sending is impossible.
- [ ] An automated accessibility check finds no serious problem.

## Tests

- Event stream parser, including events split across network packets.
- State transitions.
- One end-to-end test with the fake provider: ask, read, open the source.

## Suggested PRs

1. Stream client and state logic, test first.
2. Desktop page and source panel.
3. Remaining states, mobile and accessibility.

## Watch out for

- `EventSource` only supports GET. Read the POST response with `fetch` and a stream reader.
- Scroll to new text only if the visitor is already at the bottom.
