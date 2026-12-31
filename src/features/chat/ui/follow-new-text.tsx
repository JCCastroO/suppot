// New text comes into view only for a visitor who was at the bottom of the page
// (spec 10, "Watch out for"). A class, because only `getSnapshotBeforeUpdate`
// reads the page as it was just before the new text.

import { Component } from "react";

/** Of a scroll position that is not a whole number of pixels. */
const tolerance = 2;

export class FollowNewText extends Component<{ text: unknown }> {
  /** The height of the page, if the visitor is at its bottom. */
  getSnapshotBeforeUpdate(): number | null {
    const { scrollHeight, clientHeight } = document.documentElement;
    const atBottom = window.scrollY + clientHeight >= scrollHeight - tolerance;
    return atBottom ? scrollHeight : null;
  }

  componentDidUpdate(
    previous: Readonly<{ text: unknown }>,
    _: unknown,
    height: number | null,
  ) {
    const { scrollHeight } = document.documentElement;
    if (previous.text === this.props.text || height === null) return;

    if (scrollHeight > height) window.scrollTo(window.scrollX, scrollHeight);
  }

  render() {
    return null;
  }
}
