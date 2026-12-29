import { Socket } from "node:net";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  createFakeProvider,
  type AiErrorCode,
  type AiProvider,
  type AnswerEvent,
  type AnswerInput,
  type EmbedOutput,
} from "@/shared/ai";
import type { Result } from "@/shared/lib/result";

const input: AnswerInput = {
  instructions: "Answer from the sources.",
  messages: [{ role: "user", content: "How long do refunds take?" }],
  maxOutputTokens: 500,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function read(events: AsyncIterable<AnswerEvent>) {
  const all: AnswerEvent[] = [];
  for await (const event of events) all.push(event);
  return all;
}

async function vectorsOf(texts: string[]): Promise<number[][]> {
  const result = await createFakeProvider().embed(texts);
  if (!result.ok) throw new Error(result.error.code);
  return result.value.vectors;
}

const delta = (text: string) => ({ type: "delta", text });
const failed = (code: AiErrorCode) => ({ type: "failed", code });

const dot = (a: number[], b: number[]) =>
  a.reduce((sum, value, i) => sum + value * b[i], 0);

/** About `count` distinct words. */
const filler = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(" ");

const timedOut = () =>
  AbortSignal.abort(new DOMException("too slow", "TimeoutError"));

describe("the fake provider", () => {
  it("implements the contract", () => {
    expectTypeOf(createFakeProvider()).toEqualTypeOf<AiProvider>();
    expectTypeOf<ReturnType<AiProvider["embed"]>>().toEqualTypeOf<
      Promise<Result<EmbedOutput, AiErrorCode>>
    >();
  });

  it("needs no key and makes no network call", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const fetch = vi.spyOn(globalThis, "fetch");
    const connect = vi.spyOn(Socket.prototype, "connect");
    const fake = createFakeProvider();

    await fake.embed(["text"]);
    await read(fake.streamAnswer(input));

    expect(fetch).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it("gives the same output for the same input", async () => {
    const run = async () => {
      const fake = createFakeProvider();

      return [
        await fake.embed(["Refunds take five days.", ""]),
        await read(fake.streamAnswer(input)),
      ];
    };

    expect(await run()).toEqual(await run());
  });
});

describe("fake embeddings", () => {
  it("have 1536 numbers and are never all zeros", async () => {
    const vectors = await vectorsOf(["Refunds take five days.", "", " ?! "]);

    expect(vectors).toHaveLength(3);
    for (const vector of vectors) {
      expect(vector).toHaveLength(1536);
      expect(vector.every(Number.isFinite)).toBe(true);
      expect(Math.hypot(...vector)).toBeCloseTo(1);
    }
  });

  it("keep the input order", async () => {
    const texts = ["refunds", "shipping", "warranty"];
    const alone = await Promise.all(
      texts.map(async (text) => (await vectorsOf([text]))[0]),
    );

    expect(await vectorsOf(texts)).toEqual(alone);
    expect(alone[0]).not.toEqual(alone[1]);
  });

  it("ignore case, punctuation and repeated words", async () => {
    const [first, second] = await vectorsOf([
      "Refunds, REFUNDS take days!",
      "days take refunds",
    ]);

    expect(first).toEqual(second);
  });

  it("score a passage with the question's words higher", async () => {
    const question = "how long do refunds take";
    const [asked, related, unrelated] = await vectorsOf([
      question,
      `${filler("alpha", 150)} ${question} ${filler("beta", 150)}`,
      filler("gamma", 306),
    ]);

    expect(dot(asked, related)).toBeGreaterThan(dot(asked, unrelated));
  });

  it("report input tokens only", async () => {
    const result = await createFakeProvider().embed(["Refunds take days."]);

    expect(result).toMatchObject({
      ok: true,
      value: { usage: { inputTokens: expect.any(Number), outputTokens: 0 } },
    });
    expect(result.ok && result.value.usage.inputTokens).toBeGreaterThan(0);
  });
});

describe("fake answers", () => {
  it("stream several deltas with a citation, then usage", async () => {
    const events = await read(createFakeProvider().streamAnswer(input));
    const deltas = events.slice(0, -1);
    const last = events.at(-1);

    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.every((event) => event.type === "delta")).toBe(true);
    expect(
      deltas.map((event) => (event.type === "delta" ? event.text : "")).join(""),
    ).toContain("[1]");
    expect(last?.type).toBe("completed");
    if (last?.type !== "completed") return;
    expect(last.usage.inputTokens).toBeGreaterThan(0);
    expect(last.usage.outputTokens).toBeGreaterThan(0);
  });

  it("stream the given deltas", async () => {
    const fake = createFakeProvider({ deltas: ["NO_", "ANS", "WER"] });

    expect(await read(fake.streamAnswer(input))).toEqual([
      delta("NO_"),
      delta("ANS"),
      delta("WER"),
      expect.objectContaining({ type: "completed" }),
    ]);
  });
});

describe("fake failures", () => {
  it("fail embed with the given code", async () => {
    const fake = createFakeProvider({ embedError: "QUOTA_EXHAUSTED" });

    expect(await fake.embed(["text"])).toMatchObject({
      ok: false,
      error: { code: "QUOTA_EXHAUSTED" },
    });
  });

  it("fail streamAnswer before any delta", async () => {
    const fake = createFakeProvider({
      streamError: { code: "RATE_LIMITED" },
    });

    expect(await read(fake.streamAnswer(input))).toEqual([
      failed("RATE_LIMITED"),
    ]);
  });

  it("fail streamAnswer after some deltas", async () => {
    const fake = createFakeProvider({
      deltas: ["one", "two", "three"],
      streamError: { code: "UNAVAILABLE", afterDeltas: 2 },
    });

    expect(await read(fake.streamAnswer(input))).toEqual([
      delta("one"),
      delta("two"),
      failed("UNAVAILABLE"),
    ]);
  });
});

describe("a cancelled fake call", () => {
  it.each([
    { signal: timedOut(), code: "TIMEOUT" },
    { signal: AbortSignal.abort(), code: "UNAVAILABLE" },
    { signal: AbortSignal.abort("client left"), code: "UNAVAILABLE" },
    { signal: AbortSignal.abort(null), code: "UNAVAILABLE" },
  ] as const)("ends with $code", async ({ signal, code }) => {
    const fake = createFakeProvider();

    expect(await fake.embed(["text"], signal)).toMatchObject({
      ok: false,
      error: { code },
    });
    expect(await read(fake.streamAnswer(input, signal))).toEqual([
      failed(code),
    ]);
  });

  it("ends with TIMEOUT for AbortSignal.timeout", async () => {
    const signal = AbortSignal.timeout(1);
    await vi.waitFor(() => expect(signal.aborted).toBe(true));

    expect(await read(createFakeProvider().streamAnswer(input, signal))).toEqual(
      [failed("TIMEOUT")],
    );
  });

  it.each([1, 3])("sends no delta after an abort at delta %i", async (at) => {
    const controller = new AbortController();
    const fake = createFakeProvider({ deltas: ["one", "two", "three"] });
    const events: AnswerEvent[] = [];

    for await (const event of fake.streamAnswer(input, controller.signal)) {
      events.push(event);
      if (events.length === at) controller.abort();
    }

    expect(events).toEqual([
      ...["one", "two", "three"].slice(0, at).map(delta),
      failed("UNAVAILABLE"),
    ]);
  });

  it("reports the abort rather than the configured failure", async () => {
    const fake = createFakeProvider({
      embedError: "RATE_LIMITED",
      streamError: { code: "RATE_LIMITED" },
    });

    expect(await fake.embed(["text"], timedOut())).toMatchObject({
      error: { code: "TIMEOUT" },
    });
    expect(await read(fake.streamAnswer(input, timedOut()))).toEqual([
      failed("TIMEOUT"),
    ]);
  });
});
