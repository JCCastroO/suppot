import type { ResponseStreamEvent } from "openai/resources/responses/responses";
import { z } from "zod";

import { codeOfProviderError, type ProviderFailure } from "./openai-errors";
import type { TokenUsage } from "./provider";

// How the final event of a Responses API stream ends an answer (ADR 0013).

export type Ending =
  | { usage: TokenUsage; cutShort?: boolean }
  | { failure: ProviderFailure };

/** What is read from a final response. A part of the wrong shape is left out. */
const finalResponse = z
  .object({
    usage: z
      .object({
        input_tokens: z.int().nonnegative(),
        output_tokens: z.int().nonnegative(),
      })
      .optional()
      .catch(undefined),
    incomplete_details: z
      .object({ reason: z.string() })
      .optional()
      .catch(undefined),
    error: z.object({ code: z.string() }).optional().catch(undefined),
  })
  .catch({});

function failed(providerCode: unknown): Ending {
  return {
    failure: { code: codeOfProviderError(providerCode), providerCode },
  };
}

/** Undefined for an event that does not end the answer. */
export function endingOf(
  event: ResponseStreamEvent,
  hasText: boolean,
): Ending | undefined {
  if (event.type === "error") return failed(event.code);

  if (
    event.type !== "response.completed" &&
    event.type !== "response.incomplete" &&
    event.type !== "response.failed"
  ) {
    return undefined;
  }

  const response = finalResponse.parse(event.response);

  if (event.type === "response.failed") return failed(response.error?.code);

  const reason = response.incomplete_details?.reason;
  const cutShort = event.type === "response.incomplete";
  // An empty cut-off answer would be stored as "not found", and a filtered one
  // is not an answer.
  const usable = !cutShort || (reason === "max_output_tokens" && hasText);

  if (!usable || !response.usage) {
    return { failure: { code: "INVALID_REQUEST", providerCode: reason } };
  }

  return {
    usage: {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    },
    cutShort,
  };
}
