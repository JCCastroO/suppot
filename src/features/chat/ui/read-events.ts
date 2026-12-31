// Reads the server-sent events of an answer. It runs in the browser, so it
// imports no server code. The data is text of customers and documents: it is
// never logged.

import { streamEventSchema, type StreamEvent } from "../chat-events";

const eventNames = new Set<string>(
  streamEventSchema.options.map((option) => option.shape.type.value),
);

const fieldOf = (lines: string[], name: string) =>
  lines.find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);

/** Undefined for an unknown event. Throws if the data cannot be read. */
function parseEvent(block: string): StreamEvent | undefined {
  const lines = block.split("\n");
  const type = fieldOf(lines, "event");
  if (type === undefined || !eventNames.has(type)) return undefined;

  const data: unknown = JSON.parse(fieldOf(lines, "data") ?? "");
  return streamEventSchema.parse({ ...(data as object), type });
}

/**
 * The events of the body, in order, until it closes. An event that it did not
 * finish is left out. Throws if the body breaks or an event cannot be read.
 * The body is cancelled when the reading ends, however it ends.
 */
export async function* readEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<StreamEvent, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let unfinished = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;

      // A packet may end anywhere, also inside a character.
      const text = unfinished + decoder.decode(value, { stream: true });
      const blocks = text.split("\n\n");
      unfinished = blocks.pop()!;

      for (const block of blocks) {
        const event = parseEvent(block);
        if (event) yield event;
      }
    }
  } finally {
    // A broken body rejects, and there is nothing left to stop.
    reader.cancel().catch(() => {});
  }
}
