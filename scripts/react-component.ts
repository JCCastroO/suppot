// Must be the first import of a script that loads @/features/chat: eval.ts and
// delete-old-conversations.ts (ADR 0026, ADR 0028). With the
// react-server condition, React exports no `Component`, and @/features/chat
// also exports a component whose class extends it when it is loaded. Nothing
// is rendered in a script, so an empty class is enough.

// The default import is React's own exports object, which the other modules
// read. A namespace import would be a copy.
import React from "react";

const react = React as { Component?: unknown };
react.Component ??= class {};
