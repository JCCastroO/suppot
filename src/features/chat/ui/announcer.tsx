// The one live region of the chat (spec 10, "Accessibility"). The visible texts
// are not live, so that nothing is announced twice.

import { useState } from "react";

import { type Announcement, announcementOf } from "./announcement";
import type { ChatState } from "./chat-state";

export function Announcer({ state }: { state: ChatState }) {
  // The last one stays while there is nothing new, so that the region does not
  // change as the text arrives.
  const [shown, setShown] = useState<Announcement>();
  const next = announcementOf(state);
  if (next && next.id !== shown?.id) setShown(next);

  // In the page before it has a text, or the first one is not announced. A new
  // element for each, so that an equal text is announced again.
  return (
    <div role="status" className="sr-only">
      {shown && <p key={shown.id}>{shown.text}</p>}
    </div>
  );
}
