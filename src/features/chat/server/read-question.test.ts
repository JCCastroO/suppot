import { afterEach, describe, expect, it, vi } from "vitest";

import { logger } from "@/shared/lib/logger";

import { maxQuestionLength } from "../question-limits";
import { readQuestion } from "./read-question";

const eightKilobytes = 8192;
const conversationId = "4b0f4f0e-8f0a-4c1e-9a53-2f6f1d2b7c11";
const json = "application/json";

afterEach(() => {
  vi.restoreAllMocks();
});

/** A request with the Content-Length of its body, unless `headers` says other. */
function request(
  body: string,
  headers: Record<string, string | undefined> = {},
): Request {
  const all = Object.entries({
    "content-type": json,
    "content-length": String(Buffer.byteLength(body)),
    ...headers,
  }).filter((header): header is [string, string] => header[1] !== undefined);

  return new Request("http://localhost/api/messages", {
    method: "POST",
    body,
    headers: all,
  });
}

const send = (body: unknown) => readQuestion(request(JSON.stringify(body)));

const codeOf = async (upload: Request) => {
  const result = await readQuestion(upload);
  return result.ok ? "ok" : result.error.code;
};

describe("the body of a message", () => {
  it("gives the question", async () => {
    expect(await send({ question: "Can I return shoes?" })).toEqual({
      ok: true,
      value: { question: "Can I return shoes?" },
    });
  });

  it("gives the conversation id when there is one", async () => {
    expect(await send({ conversationId, question: "And then?" })).toEqual({
      ok: true,
      value: { conversationId, question: "And then?" },
    });
  });

  it("gives the token of the bot check when there is one", async () => {
    expect(await send({ question: "Why?", turnstileToken: "" })).toEqual({
      ok: true,
      value: { question: "Why?", turnstileToken: "" },
    });
  });

  // The bot check refuses it, with its own message.
  it("does not check the length of the token", async () => {
    const turnstileToken = "a".repeat(2049);

    expect(await send({ question: "Why?", turnstileToken })).toMatchObject({
      ok: true,
    });
  });

  it.each([
    ["letters of 1 byte", "a".repeat(500)],
    ["letters of 3 bytes", "語".repeat(500)],
    ["emoji", "😀".repeat(250)],
    ["line breaks and quotes", `a${'\n"'.repeat(249)}a`],
  ])(
    "takes the longest question and token together: %s",
    async (_, question) => {
      const body = {
        conversationId,
        question,
        turnstileToken: "a".repeat(2048),
      };

      expect(await send(body)).toMatchObject({ ok: true });
    },
  );

  it.each(["1", "null"])("refuses the token %s", async (turnstileToken) => {
    const body = `{"question":"Why?","turnstileToken":${turnstileToken}}`;

    expect(await codeOf(request(body))).toBe("INVALID_INPUT");
  });

  it("ignores unknown fields", async () => {
    expect(await send({ question: "Why?", visitorId: "x" })).toStrictEqual({
      ok: true,
      value: { question: "Why?" },
    });
  });
});

describe("the question", () => {
  const questionOf = async (question: string) => {
    const result = await send({ question });
    return result.ok ? result.value.question : result.error.code;
  };

  it("is trimmed", async () => {
    expect(await questionOf(" \n\tWhy? \r\n")).toBe("Why?");
  });

  it.each([1, 500])("can have %i characters", async (length) => {
    expect(await questionOf("a".repeat(length))).toHaveLength(length);
  });

  it("has the limit that the browser also uses", async () => {
    const longest = "a".repeat(maxQuestionLength);

    expect(await questionOf(longest)).toBe(longest);
    expect(await questionOf(`${longest}a`)).toBe("INVALID_INPUT");
  });

  it("cannot have 501 characters", async () => {
    expect(await questionOf("a".repeat(501))).toBe("INVALID_INPUT");
  });

  it("is counted after the trim", async () => {
    expect(await questionOf(` ${"a".repeat(500)} `)).toHaveLength(500);
  });

  it("is counted as JavaScript string length", async () => {
    // Each of these is one character on screen and two in a string.
    expect(await questionOf("😀".repeat(250))).toHaveLength(500);
    expect(await questionOf(`${"😀".repeat(250)}a`)).toBe("INVALID_INPUT");
  });
});

describe("INVALID_INPUT", () => {
  it.each<[string, string]>([
    ["invalid JSON", '{"question":'],
    ["an empty body", ""],
    ["a body that is not an object", '"Why?"'],
    ["null", "null"],
    ["no question", "{}"],
    ["a question that is not text", '{"question":1}'],
    ["an empty question", '{"question":""}'],
    ["a question of spaces", '{"question":"  "}'],
    ["a NUL character", '{"question":"a\\u0000b"}'],
    [
      "a conversation id that is not a UUID",
      '{"conversationId":"1","question":"Why?"}',
    ],
    [
      "a conversation id that is null",
      '{"conversationId":null,"question":"Why?"}',
    ],
  ])("is returned for %s", async (_, body) => {
    expect(await codeOf(request(body))).toBe("INVALID_INPUT");
  });
});

describe("the Content-Type", () => {
  const body = '{"question":"Why?"}';
  const withType = (type: string | undefined) =>
    codeOf(request(body, { "content-type": type }));

  it.each([
    "application/json; charset=utf-8",
    "application/json ;charset=UTF-8",
    "Application/JSON",
  ])("can be %s", async (type) => {
    expect(await withType(type)).toBe("ok");
  });

  it.each([
    "text/plain",
    "application/x-www-form-urlencoded",
    "application/jsonp",
    "application/problem+json",
    "text/plain; a=application/json",
  ])("cannot be %s", async (type) => {
    expect(await withType(type)).toBe("INVALID_INPUT");
  });

  it("cannot be missing", async () => {
    // A string body gets text/plain of its own, so the header is removed.
    const upload = request(body);
    upload.headers.delete("content-type");

    expect(await codeOf(upload)).toBe("INVALID_INPUT");
  });
});

describe("the Content-Length", () => {
  const body = '{"question":"Why?"}';
  /** A valid body padded to `length` bytes. */
  const padded = (length: number) => body.padEnd(length, " ");

  it("can be 8 KB", async () => {
    expect(await codeOf(request(padded(eightKilobytes)))).toBe("ok");
  });

  it.each<[string, string | undefined]>([
    ["above 8 KB", String(eightKilobytes + 1)],
    ["missing", undefined],
    ["empty", ""],
    ["not a number", "many"],
    ["negative", "-1"],
    ["a list", "19, 19"],
  ])("cannot be %s, and the body is not read", async (_, length) => {
    const upload = request(body, { "content-length": length });

    expect(await codeOf(upload)).toBe("INVALID_INPUT");
    expect(upload.bodyUsed).toBe(false);
    expect(upload.body?.locked).toBe(false);
  });
});

describe("a body that breaks off", () => {
  it("gives INVALID_INPUT and does not throw", async () => {
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) controller.enqueue(Buffer.from('{"question":'));
        else controller.error(new Error("aborted"));
      },
    });
    const upload = new Request("http://localhost/api/messages", {
      method: "POST",
      body: stream,
      headers: { "content-type": json, "content-length": "100" },
      // Required by Node for a stream.
      duplex: "half",
    } as RequestInit);

    expect(await codeOf(upload)).toBe("INVALID_INPUT");
  });
});

describe("the question of a refused request", () => {
  const secret = "my secret question";

  it.each<[string, string]>([
    ["invalid JSON", `{"question":"${secret}`],
    ["a long question", JSON.stringify({ question: secret.repeat(30) })],
    ["a NUL character", JSON.stringify({ question: `${secret}\0` })],
    [
      "a bad conversation id",
      JSON.stringify({ conversationId: secret, question: secret }),
    ],
  ])("is not logged or in the message for %s", async (_, body) => {
    const spies = [
      ...(["info", "warn", "error"] as const).map((method) =>
        vi.spyOn(logger, method),
      ),
      ...(["log", "info", "warn", "error", "debug"] as const).map((method) =>
        vi.spyOn(console, method),
      ),
    ];

    const result = await readQuestion(request(body));

    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("secret");
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
