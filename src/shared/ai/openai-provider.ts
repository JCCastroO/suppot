import OpenAI, { type ClientOptions } from "openai";
import { z } from "zod";

import { err, ok, type Result } from "@/shared/lib/result";

import {
  failureMessage,
  failureOf,
  logFailure,
  type ProviderFailure,
} from "./openai-errors";
import type { EmbeddingModel } from "./prices";
import {
  abortedCode,
  embeddingDimensions,
  type AiErrorCode,
  type AiProvider,
  type EmbedOutput,
} from "./provider";

const baseURL = "https://api.openai.com/v1";
const textsPerRequest = 100;
const retryDelaysMs = [1_000, 4_000];
const defaultLimits = { requestMs: 30_000 };

export type OpenAiProviderOptions = {
  apiKey: string;
  models: { embedding: EmbeddingModel };
  /** The transport. Tests replace it. */
  fetch?: typeof globalThis.fetch;
  /** How long one request may take, including reading its body. */
  limits?: { requestMs: number };
};

/** Exactly one vector for each of the `count` texts, and the usage. */
const embeddingsResponse = (count: number) =>
  z.object({
    data: z
      .array(
        z.object({
          index: z.int(),
          embedding: z.array(z.number()).length(embeddingDimensions),
        }),
      )
      .length(count)
      // The items say which text they belong to. Each must say a different one.
      .transform((items) => items.toSorted((a, b) => a.index - b.index))
      .refine((items) => items.every(({ index }, i) => index === i)),
    usage: z.object({ prompt_tokens: z.int().nonnegative() }),
  });

type Attempt =
  | { ok: true; value: EmbedOutput }
  | { ok: false; failure: ProviderFailure };

/** Only an error response: a call that got none may have been billed. */
const isRetryable = ({ code, status }: ProviderFailure) =>
  status !== undefined && (code === "RATE_LIMITED" || status >= 500);

/** Resolves after `ms`, or as soon as the signal aborts. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}

/** The constructor's own error can quote OPENAI_CUSTOM_HEADERS, so it is dropped. */
function createClient(options: ClientOptions): OpenAI {
  try {
    return new OpenAI(options);
  } catch {
    throw new Error(
      "The OpenAI client could not be created. Unset OPENAI_CUSTOM_HEADERS: the app does not use it, and a malformed value causes this.",
    );
  }
}

export function createOpenAiProvider({
  apiKey,
  models,
  fetch,
  limits = defaultLimits,
}: OpenAiProviderOptions): Pick<AiProvider, "embed"> {
  const send = fetch ?? globalThis.fetch;
  // The SDK reads an environment variable for every option left undefined, so
  // each one that shapes a request or its logging is set here.
  const client = createClient({
    apiKey,
    adminAPIKey: null,
    organization: null,
    project: null,
    baseURL,
    maxRetries: 0,
    logLevel: "off",
    // No option stops the SDK from adding the headers of OPENAI_CUSTOM_HEADERS,
    // which can replace the key. So the headers it built are all replaced.
    fetch: (url, init) =>
      send(url, {
        ...init,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
      }),
  });

  async function sendBatch(
    texts: string[],
    signal?: AbortSignal,
  ): Promise<Attempt> {
    // Not the SDK's `timeout`, so that a timeout is told apart by this signal.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), limits.requestMs);

    try {
      const { data, response, request_id } = await client.embeddings
        .create(
          {
            model: models.embedding,
            input: texts,
            // The SDK asks for base64 by default.
            encoding_format: "float",
          },
          {
            signal: AbortSignal.any(
              signal ? [signal, timeout.signal] : [timeout.signal],
            ),
          },
        )
        .withResponse();
      const parsed = embeddingsResponse(texts.length).safeParse(data);

      if (!parsed.success) {
        return {
          ok: false,
          failure: {
            code: "INVALID_REQUEST",
            status: response.status,
            providerRequestId: request_id,
          },
        };
      }

      return {
        ok: true,
        value: {
          vectors: parsed.data.data.map(({ embedding }) => embedding),
          usage: {
            inputTokens: parsed.data.usage.prompt_tokens,
            outputTokens: 0,
          },
        },
      };
    } catch (error) {
      return {
        ok: false,
        failure: timeout.signal.aborted
          ? { code: "TIMEOUT" }
          : failureOf(error),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function embedBatch(
    texts: string[],
    signal?: AbortSignal,
  ): Promise<Result<EmbedOutput, AiErrorCode>> {
    for (let retries = 0; ; retries++) {
      if (signal?.aborted) return err(abortedCode(signal), failureMessage);

      const attempt = await sendBatch(texts, signal);
      if (attempt.ok) return ok(attempt.value);
      // The caller's cancellation is not a failure of the provider: no log.
      if (signal?.aborted) return err(abortedCode(signal), failureMessage);

      const delay = retryDelaysMs[retries];

      if (delay === undefined || !isRetryable(attempt.failure)) {
        logFailure(attempt.failure);
        return err(attempt.failure.code, failureMessage);
      }
      await wait(delay, signal);
    }
  }

  return {
    async embed(texts, signal) {
      // Also for an empty list, which reaches no batch.
      if (signal?.aborted) return err(abortedCode(signal), failureMessage);

      const vectors: number[][] = [];
      let inputTokens = 0;

      for (let start = 0; start < texts.length; start += textsPerRequest) {
        const batch = await embedBatch(
          texts.slice(start, start + textsPerRequest),
          signal,
        );
        // No partial vectors: the whole call fails.
        if (!batch.ok) return batch;

        vectors.push(...batch.value.vectors);
        inputTokens += batch.value.usage.inputTokens;
      }

      return ok({ vectors, usage: { inputTokens, outputTokens: 0 } });
    },
  };
}
