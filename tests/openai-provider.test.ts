import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createOpenAiProvider, type AiErrorCode } from "@/shared/ai";

// The transport is always a stub or a local server: nothing reaches OpenAI.

const apiKey = "sk-test-0123456789";
const secretText = "What is the refund policy for Maria?";

let output: string;

beforeEach(() => {
  output = "";
  const capture = (chunk: unknown) => {
    output += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(capture);
  vi.spyOn(process.stderr, "write").mockImplementation(capture);
  for (const method of ["log", "debug", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      output += args.map((arg) => JSON.stringify(arg)).join(" ");
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const logged = () =>
  output
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

type Call = {
  url: string;
  headers: Headers;
  body: { model: string; input: string[]; encoding_format: string };
  signal: AbortSignal;
};

type Reply = (call: Call, index: number) => Response | Promise<Response>;

/** A transport that records each request and rejects when it is aborted. */
function stub(reply: Reply = ({ body }) => embeddings(body.input)) {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = (url, init) => {
    const call: Call = {
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
      signal: init!.signal!,
    };
    calls.push(call);

    return new Promise((resolve, reject) => {
      call.signal.addEventListener("abort", () => reject(call.signal.reason));
      Promise.resolve()
        .then(() => reply(call, calls.length - 1))
        .then(resolve, reject);
    });
  };

  return { calls, fetch };
}

const never = () => new Promise<never>(() => {});

/** A vector that holds the number at the end of its text. */
function vectorOf(text: string): number[] {
  const vector = new Array<number>(1536).fill(0);
  vector[0] = Number(/\d+$/.exec(text)?.[0] ?? 0);
  return vector;
}

const items = (input: string[]) =>
  input.map((text, index) => ({
    object: "embedding",
    index,
    embedding: vectorOf(text),
  }));

function json(body: unknown, status = 200, headers: HeadersInit = {}) {
  return Response.json(body, {
    status,
    headers: { "x-request-id": "req_123", ...headers },
  });
}

/** One token per text. */
const embeddings = (input: string[], data: unknown = items(input)) =>
  json({
    object: "list",
    data,
    model: "text-embedding-3-small",
    usage: { prompt_tokens: input.length, total_tokens: input.length },
  });

const failure = (
  status: number,
  error: Record<string, unknown> = {},
  headers?: HeadersInit,
) => json({ error: { message: "nope", ...error } }, status, headers);

const texts = (count: number) =>
  Array.from({ length: count }, (_, i) => `text ${i}`);

function provider(
  fetch: typeof globalThis.fetch,
  limits?: { requestMs: number },
) {
  return createOpenAiProvider({
    apiKey,
    models: { embedding: "text-embedding-3-small", answer: "gpt-6-luna" },
    reasoningEffort: "none",
    fetch,
    limits,
  });
}

const failed = (code: AiErrorCode) => ({
  ok: false,
  error: { code, message: "The AI provider could not complete the call." },
});

/** Runs a call under fake timers, past both retry delays. */
async function pastRetries<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const result = run();
  await vi.advanceTimersByTimeAsync(5_000);
  return result;
}

describe("embed batches", () => {
  it("sends the texts to the configured model, as numbers", async () => {
    const { calls, fetch } = stub();

    await provider(fetch).embed(["text 1", "text 2"]);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.openai.com/v1/embeddings");
    expect(calls[0].headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(calls[0].body).toEqual({
      model: "text-embedding-3-small",
      input: ["text 1", "text 2"],
      encoding_format: "float",
    });
  });

  it.each([
    { count: 1, sizes: [1] },
    { count: 100, sizes: [100] },
    { count: 101, sizes: [100, 1] },
    { count: 250, sizes: [100, 100, 50] },
  ])("splits $count texts into $sizes", async ({ count, sizes }) => {
    const { calls, fetch } = stub();

    await provider(fetch).embed(texts(count));

    expect(calls.map((call) => call.body.input.length)).toEqual(sizes);
    expect(calls.flatMap((call) => call.body.input)).toEqual(texts(count));
  });

  it("sends one request at a time", async () => {
    let inFlight = 0;
    let most = 0;
    const { fetch } = stub(async ({ body }) => {
      most = Math.max(most, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return embeddings(body.input);
    });

    await provider(fetch).embed(texts(300));

    expect(most).toBe(1);
  });

  it("returns the vectors in input order when the items are shuffled", async () => {
    const { fetch } = stub(({ body }) =>
      embeddings(body.input, items(body.input).reverse()),
    );

    const result = await provider(fetch).embed(texts(250));

    expect(result.ok && result.value.vectors).toEqual(texts(250).map(vectorOf));
  });

  it("adds up the usage of all batches", async () => {
    const { fetch } = stub();

    expect(await provider(fetch).embed(texts(250))).toMatchObject({
      ok: true,
      value: { usage: { inputTokens: 250, outputTokens: 0 } },
    });
  });

  it("sends nothing for an empty list", async () => {
    const { calls, fetch } = stub();

    expect(await provider(fetch).embed([])).toEqual({
      ok: true,
      value: { vectors: [], usage: { inputTokens: 0, outputTokens: 0 } },
    });
    expect(calls).toHaveLength(0);
  });

  it("returns the error of a later batch, and no vectors", async () => {
    const { calls, fetch } = stub(({ body }, index) =>
      index === 1 ? failure(400) : embeddings(body.input),
    );

    expect(await provider(fetch).embed(texts(250))).toEqual(
      failed("INVALID_REQUEST"),
    );
    expect(calls).toHaveLength(2);
  });
});

describe("an unusable response", () => {
  const two = ["text 0", "text 1"];
  const [first, second] = items(two);
  const usage = { prompt_tokens: 2, total_tokens: 2 };
  const withVector = (embedding: unknown) => ({
    data: [first, { ...second, embedding }],
    usage,
  });

  it.each<[string, unknown]>([
    ["a short vector", withVector(second.embedding.slice(1))],
    ["a long vector", withVector([...second.embedding, 0])],
    ["a vector with a gap", withVector([...second.embedding.slice(1), null])],
    ["a vector in base64", withVector("AAAAAA==")],
    ["too few vectors", { data: [first], usage }],
    ["too many vectors", { data: [first, second, second], usage }],
    ["a repeated index", { data: [first, { ...second, index: 0 }], usage }],
    ["a wrong index", { data: [first, { ...second, index: 2 }], usage }],
    ["no index", { data: [first, { embedding: second.embedding }], usage }],
    ["no data", { usage }],
    ["no usage", { data: [first, second] }],
    ["usage without tokens", { data: [first, second], usage: {} }],
    ["an empty object", {}],
    ["null", null],
  ])("is rejected: %s", async (_, body) => {
    const { calls, fetch } = stub(() => json(body));

    expect(await provider(fetch).embed(two)).toEqual(
      failed("INVALID_REQUEST"),
    );
    expect(calls).toHaveLength(1);
    expect(logged()).toMatchObject([
      { code: "INVALID_REQUEST", status: 200, providerRequestId: "req_123" },
    ]);
  });

  it.each([
    ["an empty body", ""],
    ["a body that is not JSON", "<html></html>"],
  ])("is rejected: %s", async (_, body) => {
    const { fetch } = stub(() => new Response(body));

    expect(await provider(fetch).embed(two)).toEqual(
      failed("INVALID_REQUEST"),
    );
  });
});

const network = () => {
  throw new TypeError("fetch failed");
};
const connectTimeout = () => {
  throw new TypeError("fetch failed", {
    cause: new Error("Connect Timeout Error"),
  });
};

type Case = [name: string, reply: Reply, code: AiErrorCode, requests: number];

const status = (
  status: number,
  code: AiErrorCode,
  requests = 1,
  error?: Record<string, unknown>,
): Case => [
  `${status} ${JSON.stringify(error ?? {})}`,
  () => failure(status, error),
  code,
  requests,
];

const quota = (error: Record<string, unknown>) =>
  status(429, "QUOTA_EXHAUSTED", 1, error);

describe("provider errors", () => {
  it.each<Case>([
    quota({ type: "insufficient_quota", code: "insufficient_quota" }),
    quota({ type: "insufficient_quota" }),
    quota({ code: "insufficient_quota" }),
    quota({ code: "credit_balance_exhausted" }),
    quota({ code: "organization_spend_limit_exceeded" }),
    quota({ code: "project_spend_limit_exceeded" }),
    quota({ code: "api_key_spend_limit_exceeded" }),
    quota({ code: "organization_usage_limit_exceeded" }),
    status(429, "RATE_LIMITED", 3),
    status(429, "RATE_LIMITED", 3, {
      type: "rate_limit_error",
      code: "slow_down",
    }),
    status(429, "RATE_LIMITED", 3, { code: "rate_limit_exceeded" }),
    status(408, "TIMEOUT"),
    status(500, "UNAVAILABLE", 3),
    status(502, "UNAVAILABLE", 3),
    status(503, "UNAVAILABLE", 3),
    status(400, "INVALID_REQUEST"),
    status(401, "INVALID_REQUEST"),
    status(403, "INVALID_REQUEST"),
    status(404, "INVALID_REQUEST"),
    status(422, "INVALID_REQUEST"),
    status(409, "UNAVAILABLE"),
    status(418, "UNAVAILABLE"),
    [
      "503 that is not JSON",
      () => new Response("<html></html>", { status: 503 }),
      "UNAVAILABLE",
      3,
    ],
    [
      // The server cannot make the client retry.
      "400 with x-should-retry",
      () => failure(400, {}, { "x-should-retry": "true" }),
      "INVALID_REQUEST",
      1,
    ],
    ["a network failure", network, "UNAVAILABLE", 1],
    ["a connection timeout", connectTimeout, "TIMEOUT", 1],
    [
      "a connection lost in the body",
      () =>
        new Response(
          new ReadableStream({
            start: (stream) => stream.error(new TypeError("terminated")),
          }),
          { headers: { "content-type": "application/json" } },
        ),
      "UNAVAILABLE",
      1,
    ],
    [
      "broken JSON",
      () =>
        new Response("{", {
          headers: { "content-type": "application/json" },
        }),
      "UNAVAILABLE",
      1,
    ],
  ])("%s gives %s", async (_, reply, code, requests) => {
    const { calls, fetch } = stub(reply);

    expect(await pastRetries(() => provider(fetch).embed(["text"]))).toEqual(
      failed(code),
    );
    expect(calls).toHaveLength(requests);
    expect(logged()).toMatchObject([{ code }]);
  });
});

describe("retries", () => {
  it("wait 1 and then 4 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { calls, fetch } = stub(() => failure(429));
    const result = provider(fetch).embed(["text"]);

    for (const [wait, requests] of [
      [0, 1],
      [999, 1],
      [1, 2],
      [3_999, 2],
      [1, 3],
      [60_000, 3],
    ]) {
      await vi.advanceTimersByTimeAsync(wait);
      expect(calls).toHaveLength(requests);
    }
    expect(await result).toEqual(failed("RATE_LIMITED"));
  });

  it("can succeed, without logging a failure", async () => {
    const { calls, fetch } = stub(({ body }, index) =>
      index < 2 ? failure(503) : embeddings(body.input),
    );

    expect(
      await pastRetries(() => provider(fetch).embed(["text 7"])),
    ).toMatchObject({ ok: true, value: { vectors: [vectorOf("text 7")] } });
    expect(calls).toHaveLength(3);
    expect(output).toBe("");
  });

  it("are counted for each batch", async () => {
    // Every batch fails twice before it succeeds.
    const { calls, fetch } = stub(({ body }, index) =>
      index % 3 < 2 ? failure(500) : embeddings(body.input),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const result = provider(fetch).embed(texts(101));

    await vi.advanceTimersByTimeAsync(10_000);

    expect(await result).toMatchObject({ ok: true });
    expect(calls).toHaveLength(6);
  });

  it.each([
    { signal: new DOMException("late", "TimeoutError"), code: "TIMEOUT" },
    { signal: undefined, code: "UNAVAILABLE" },
  ] as const)(
    "stop waiting when the caller aborts: $code",
    async ({ signal, code }) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { calls, fetch } = stub(() => failure(429));
      const controller = new AbortController();
      const result = provider(fetch).embed(["text"], controller.signal);

      await vi.advanceTimersByTimeAsync(500);
      controller.abort(signal);

      // No timer is advanced: the wait itself has ended.
      expect(await result).toEqual(failed(code));
      expect(vi.getTimerCount()).toBe(0);
      expect(calls).toHaveLength(1);
      expect(output).toBe("");
    },
  );
});

describe("the request time limit", () => {
  it("is 30 seconds, and is not retried", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { calls, fetch } = stub(never);
    const done = vi.fn();
    const result = provider(fetch).embed(["text"]);
    void result.then(done);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(await result).toEqual(failed("TIMEOUT"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
    expect(logged()).toMatchObject([{ code: "TIMEOUT" }]);
  });

  it("applies to each request, not to the whole call", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { fetch } = stub(async ({ body }) => {
      await new Promise((resolve) => setTimeout(resolve, 20_000));
      return embeddings(body.input);
    });
    const result = provider(fetch).embed(texts(201));

    await vi.advanceTimersByTimeAsync(60_000);

    expect(await result).toMatchObject({ ok: true });
  });

  describe("against a server", () => {
    let server: Server;

    afterEach(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });

    /** The real transport, sent to a local server instead of OpenAI. */
    async function serve(handle: (response: ServerResponse) => void) {
      const requests = vi.fn();
      server = createServer((_, response) => {
        requests();
        handle(response);
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const { port } = server.address() as AddressInfo;
      const fetch: typeof globalThis.fetch = (_, init) =>
        globalThis.fetch(`http://127.0.0.1:${port}`, init);

      return { requests, fetch };
    }

    const stallAfterHeaders = (code: number) => (response: ServerResponse) => {
      response.writeHead(code, { "content-type": "application/json" });
      response.write('{"data":[');
    };

    it.each([
      ["never answers", () => {}],
      ["stalls after the headers", stallAfterHeaders(200)],
      ["stalls in an error body", stallAfterHeaders(503)],
    ])("ends with TIMEOUT when it %s", async (_, handle) => {
      const { requests, fetch } = await serve(handle);

      expect(
        await provider(fetch, { requestMs: 200 }).embed(["text"]),
      ).toEqual(failed("TIMEOUT"));
      expect(requests).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["before the headers", () => {}],
      ["while the body is read", stallAfterHeaders(200)],
    ])("is left by an abort %s", async (_, handle) => {
      const { requests, fetch } = await serve(handle);
      const controller = new AbortController();
      const result = provider(fetch).embed(texts(150), controller.signal);

      await vi.waitFor(() => expect(requests).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 50));
      controller.abort();

      expect(await result).toEqual(failed("UNAVAILABLE"));
      expect(requests).toHaveBeenCalledTimes(1);
      expect(output).toBe("");
    });
  });
});

describe("the caller's signal", () => {
  it.each([
    { input: ["text"], name: "a text" },
    { input: [], name: "an empty list" },
  ])("sends nothing when already aborted: $name", async ({ input }) => {
    const { calls, fetch } = stub();

    expect(await provider(fetch).embed(input, AbortSignal.abort())).toEqual(
      failed("UNAVAILABLE"),
    );
    expect(calls).toHaveLength(0);
    expect(output).toBe("");
  });

  it("stops the request in progress and sends no further batch", async () => {
    const controller = new AbortController();
    const { calls, fetch } = stub(({ body }, index) => {
      if (index === 0) return embeddings(body.input);
      controller.abort(new DOMException("late", "TimeoutError"));
      return never();
    });

    expect(
      await provider(fetch).embed(texts(300), controller.signal),
    ).toEqual(failed("TIMEOUT"));
    expect(calls).toHaveLength(2);
    expect(calls[1].signal.aborted).toBe(true);
    expect(output).toBe("");
  });
});

describe("the failure log", () => {
  it("has the code, status, provider code and request id", async () => {
    const { fetch } = stub(() => failure(401, { code: "invalid_api_key" }));

    await provider(fetch).embed(["text"]);

    expect(logged()).toEqual([
      expect.objectContaining({
        code: "INVALID_REQUEST",
        status: 401,
        providerCode: "invalid_api_key",
        providerRequestId: "req_123",
      }),
    ]);
  });

  it("never has the provider's message, the input or the key", async () => {
    const message = `Invalid input: ${secretText} (key ${apiKey.slice(0, 12)})`;
    const { fetch } = stub(() =>
      failure(400, { message, type: message, param: message }),
    );

    const result = await provider(fetch).embed([secretText]);

    expect(logged()).toHaveLength(1);
    for (const text of [output, JSON.stringify(result)]) {
      expect(text).not.toContain("refund");
      expect(text).not.toContain(apiKey.slice(0, 12));
    }
  });

  it("leaves out a provider code or request id that is free text", async () => {
    const { fetch } = stub(() =>
      failure(400, { code: secretText }, { "x-request-id": secretText }),
    );

    await provider(fetch).embed(["text"]);

    expect(output).not.toContain("refund");
    expect(logged()[0]).not.toHaveProperty("providerCode");
    expect(logged()[0]).not.toHaveProperty("providerRequestId");
  });
});

describe("the SDK's environment variables", () => {
  // Every header of a request: nothing is added, and nothing is replaced.
  const headers = {
    accept: "application/json",
    authorization: `Bearer ${apiKey}`,
    "content-type": "application/json",
  };

  it.each([200, 400, 500])(
    "change neither the request nor what is printed (%i)",
    async (code) => {
      vi.stubEnv("OPENAI_LOG", "debug");
      vi.stubEnv("OPENAI_BASE_URL", "https://elsewhere.example/v1");
      vi.stubEnv("OPENAI_API_KEY", "sk-from-the-environment");
      vi.stubEnv("OPENAI_ADMIN_KEY", "sk-admin-from-the-environment");
      vi.stubEnv("OPENAI_ORG_ID", "org-from-the-environment");
      vi.stubEnv("OPENAI_PROJECT_ID", "proj-from-the-environment");
      vi.stubEnv(
        "OPENAI_CUSTOM_HEADERS",
        [
          "Authorization: Bearer sk-from-custom-headers",
          "Content-Type: text/plain",
          "OpenAI-Organization: org-from-custom-headers",
          "X-Unrelated: value",
        ].join("\n"),
      );
      const { calls, fetch } = stub(({ body }) =>
        code === 200 ? embeddings(body.input) : failure(code),
      );

      await pastRetries(() => provider(fetch).embed([secretText]));

      expect(calls).toHaveLength(code === 500 ? 3 : 1);
      for (const call of calls) {
        expect(call.url).toBe("https://api.openai.com/v1/embeddings");
        expect(Object.fromEntries(call.headers)).toEqual(headers);
      }
      expect(output).not.toContain("refund");
      // Only the app's own line for a failure: the SDK prints nothing.
      expect(logged()).toHaveLength(code === 200 ? 0 : 1);
    },
  );

  // The SDK reads the variable in its constructor, and its error quotes it.
  it.each([
    "Authorization=Bearer sk-from-custom-headers:x",
    "Authorization Bearer sk-from-custom-headers: x",
    "Authorization: Bearer sk-from-custom-headers\rx",
  ])("are not quoted when a header is malformed (%j)", (value) => {
    vi.stubEnv("OPENAI_CUSTOM_HEADERS", value);
    let thrown: unknown;

    try {
      provider(stub().fetch);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    // Everything Node prints for an uncaught error, including any cause.
    expect(inspect(thrown)).toContain("OPENAI_CUSTOM_HEADERS");
    expect(inspect(thrown)).not.toContain("sk-from-custom-headers");
  });
});
