# Chat interface design

The approved design for [spec 10](../../specs/10-chat-interface.md), approved by the owner on 2026-12-31. Issues #124 to #127 build it.

Each screen is a PNG, to compare with, and an HTML file, to read exact sizes and colors from. The HTML is a drawing, not code to copy: it uses inline styles and fixed heights.

| Screen | 1440 × 900 | 390 × 844 |
|---|---|---|
| Empty | [desktop](desktop-empty.png) | [mobile](mobile-empty.png) |
| Searching | [desktop](desktop-searching.png) | [mobile](mobile-searching.png) |
| Slow start | [desktop](desktop-slow.png) | [mobile](mobile-slow.png) |
| Streaming | [desktop](desktop-streaming.png) | [mobile](mobile-streaming.png) |
| Answered | [desktop](desktop-answered.png) | [mobile](mobile-answered.png) |
| Source open | [desktop](desktop-source.png) | [mobile](mobile-source.png) |
| Not found | [desktop](desktop-notfound.png) | [mobile](mobile-notfound.png) |
| Limit reached | [desktop](desktop-limit.png) | [mobile](mobile-limit.png) |
| Connection lost | [desktop](desktop-lost.png) | [mobile](mobile-lost.png) |
| Stopped | [desktop](desktop-stopped.png) | |
| Failed | [desktop](desktop-failed.png) | |
| Expired conversation | [desktop](desktop-expired.png) | |
| Refused bot check | [desktop](desktop-bot.png) | |
| Question too long | [desktop](desktop-toolong.png) | |
| Turnstile widget | [desktop](desktop-turnstile.png) | |

[Foundations](foundations.png) has the colors with their contrast, the type sizes and the hover, focus and disabled styles. The favicon is [favicon.svg](favicon.svg).

## What the pictures do not show

- The input stays at the bottom of the window in every state.
- On desktop, the source panel is a full-height modal dialog at the right edge. On mobile, it is a bottom sheet.
- While searching, the yellow highlight sweeps across the text from left to right in 1.6 seconds, and repeats. With reduced motion, it stays still and full, as in the pictures.
- The font is Geist, from `src/shared/ui/fonts`.
- Cloudflare draws the Turnstile widget. The gray box only reserves its place.
- The answers and the file name are samples. The other texts are those of the app, and the app has the final word on them.
