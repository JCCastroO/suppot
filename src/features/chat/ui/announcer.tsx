// The live region of the chat (spec 10, "Accessibility"). The visible texts are
// not live, so that nothing is announced twice. A modal dialog makes the rest of
// the page silent, so an open source panel holds a region of its own, and the
// one outside is not active.

import { useState } from "react";

import { type Announcement, announcementOf } from "./announcement";
import type { ChatState } from "./chat-state";

type Props = {
  state: ChatState;
  /** Whether this region tells what is new. Each text is told by one. */
  active?: boolean;
};

export function Announcer({ state, active = true }: Props) {
  const next = announcementOf(state);
  // What was there before the region is not news to it.
  const [seen, setSeen] = useState(next?.id);
  // The last one stays while there is nothing new, so that the region does not
  // change as the text arrives.
  const [shown, setShown] = useState<Announcement>();
  if (next && next.id !== seen) {
    setSeen(next.id);
    // One that the other region tells takes the old text away from this one.
    setShown(active ? next : undefined);
  }

  // In the page before it has a text, or the first one is not announced. A new
  // element for each, so that an equal text is announced again.
  return (
    <div role="status" className="sr-only">
      {shown && <p key={shown.id}>{shown.text}</p>}
    </div>
  );
}
