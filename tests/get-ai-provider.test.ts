import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Each test loads the module anew, as a new process would.

let output: string;

beforeEach(() => {
  vi.resetModules();
  delete (globalThis as { suppotAiProvider?: unknown }).suppotAiProvider;
  output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  for (const name of [
    "AI_PROVIDER",
    "OPENAI_API_KEY",
    "OPENAI_ANSWER_MODEL",
    "OPENAI_REASONING_EFFORT",
    "OPENAI_EMBEDDING_MODEL",
  ]) {
    vi.stubEnv(name, "");
  }
});

afterEach(() => {
  delete (globalThis as { suppotAiProvider?: unknown }).suppotAiProvider;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const load = () => import("@/shared/ai");

/** A transport that answers every request with an empty completed stream. */
function stubFetch() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    const usage = { input_tokens: 1, output_tokens: 0 };
    const event = { type: "response.completed", response: { usage } };

    return new Response(`data: ${JSON.stringify(event)}\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  });
}

const input = { instructions: "Be brief.", messages: [], maxOutputTokens: 10 };

describe("getAiProvider", () => {
  it("reads the configuration on first use, not on import", async () => {
    vi.stubEnv("AI_PROVIDER", "openai");
    const { getAiProvider } = await load();

    expect(() => getAiProvider()).toThrowError(/OPENAI_API_KEY is missing/);

    // And the failure is not kept.
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    expect(getAiProvider()).toBeDefined();
  });

  it("returns the OpenAI provider with the configured values", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    vi.stubEnv("OPENAI_REASONING_EFFORT", "medium");
    const fetch = stubFetch();
    const { getAiProvider } = await load();

    for await (const event of getAiProvider().streamAnswer(input)) {
      expect(event.type).toBe("completed");
    }

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: "gpt-6-luna",
      reasoning: { effort: "medium" },
    });
    expect(output).toBe("");
  });

  it("returns the fake without a key and without a request", async () => {
    vi.stubEnv("AI_PROVIDER", "fake");
    const fetch = stubFetch();
    const { getAiProvider } = await load();

    const events = [];
    for await (const event of getAiProvider().streamAnswer(input)) {
      events.push(event);
    }

    expect(events[0]).toEqual({ type: "delta", text: "This is an answer " });
    expect(events.at(-1)?.type).toBe("completed");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("warns about the fake once per process", async () => {
    vi.stubEnv("AI_PROVIDER", "fake");
    const first = (await load()).getAiProvider;
    expect(output).toBe("");

    const provider = first();
    expect(first()).toBe(provider);
    // A second copy of the module, as in a production build.
    vi.resetModules();
    expect((await load()).getAiProvider()).toBe(provider);

    const lines = output.split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      level: 40,
      msg: expect.stringContaining("fake AI provider"),
    });
  });
});
