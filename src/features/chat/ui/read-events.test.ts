import { describe, expect, it, vi } from "vitest";

import type { StreamEvent } from "../chat-events";
import { readEvents } from "./read-events";

const start: StreamEvent = {
  type: "start",
  conversationId: "4b0f4f0e-8f0a-4c1e-9a53-2f6f1d2b7c11",
  messageId: "9d2c6c3a-1b7e-4f0a-8d0e-5a4b3c2d1e0f",
};
// Characters of 2, 3 and 4 bytes, and a line break inside the data.
const delta: StreamEvent = { type: "delta", text: "Até 30 € 😀 語\n\n" };
const done: StreamEvent = {
  type: "done",
  outcome: "answered",
  content: "Até 30 € 😀 語 [1]",
  sources: [
    {
      citationNumber: 1,
      documentName: "política.pdf",
      page: 2,
      excerpt: "Até 30 €.",
    },
  ],
};
const failure: StreamEvent = {
  type: "error",
  code: "ANSWER_TIMEOUT",
  message: "The answer took too long. Try again.",
  retryable: true,
};

/** As the server writes it. */
const block = (name: string, data: string) =>
  `event: ${name}\ndata: ${data}\n\n`;
const encoded = ({ type, ...data }: StreamEvent) =>
  block(type, JSON.stringify(data));
const bytesOf = (text: string) => new TextEncoder().encode(text);

function streamOf(...packets: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const packet of packets) controller.enqueue(packet);
      controller.close();
    },
  });
}

async function eventsOf(body: ReadableStream<Uint8Array>) {
  const events: StreamEvent[] = [];
  for await (const event of readEvents(body)) events.push(event);
  return events;
}

const wellFormed = [start, delta, delta, done];
const wellFormedText = wellFormed.map(encoded).join("");

describe("the events of a stream", () => {
  it.each([
    ["an answer", wellFormed],
    ["a failed answer", [start, delta, failure]],
  ])("are given in order for %s", async (_, events) => {
    const packets = events.map((event) => bytesOf(encoded(event)));

    expect(await eventsOf(streamOf(...packets))).toEqual(events);
  });

  it("are all given when they come in one packet", async () => {
    expect(await eventsOf(streamOf(bytesOf(wellFormedText)))).toEqual(
      wellFormed,
    );
  });

  // Also inside a character and between the two line breaks of an event.
  it("are the same when the stream is split at any byte", async () => {
    const bytes = bytesOf(wellFormedText);

    for (let split = 0; split <= bytes.length; split += 1) {
      const events = await eventsOf(
        streamOf(bytes.slice(0, split), bytes.slice(split)),
      );
      expect(events, `split at ${split}`).toEqual(wellFormed);
    }
  });

  it("are the same when every packet is one byte", async () => {
    const packets = [...bytesOf(wellFormedText)].map((byte) =>
      Uint8Array.of(byte),
    );

    expect(await eventsOf(streamOf(...packets))).toEqual(wellFormed);
  });

  it.each(["ping", "toString", "Delta"])(
    "leave out the unknown event %s, whatever its data",
    async (name) => {
      const text = `${block(name, "not JSON")}${encoded(delta)}`;

      expect(await eventsOf(streamOf(bytesOf(text)))).toEqual([delta]);
    },
  );

  it("leave out an event that the stream did not finish", async () => {
    const text = `${encoded(delta)}${encoded(done).slice(0, -1)}`;

    expect(await eventsOf(streamOf(bytesOf(text)))).toEqual([delta]);
  });

  it.each<[string, string]>([
    ["data that is not JSON", block("delta", "{")],
    ["no data", "event: delta\n\n"],
    ["data that is not an object", block("delta", "null")],
    ["a missing field", block("delta", "{}")],
    ["a field of another type", block("delta", '{"text":1}')],
    ["an unknown outcome", encoded(done).replace("answered", "maybe")],
    ["an unknown error code", encoded(failure).replace("ANSWER_", "OTHER_")],
    ["a source without a page", encoded(done).replace('"page":2,', "")],
  ])("cannot be read with %s", async (_, text) => {
    await expect(eventsOf(streamOf(bytesOf(text)))).rejects.toThrow();
  });

  it("cancel the stream when the reader stops", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytesOf(encoded(delta)));
      },
      cancel,
    });

    for await (const event of readEvents(body)) {
      expect(event).toEqual(delta);
      break;
    }

    expect(cancel).toHaveBeenCalledOnce();
  });
});
