import { APIConnectionError, APIConnectionTimeoutError, APIError } from "openai";

import { asIdentifier, logger } from "@/shared/lib/logger";

import type { AiErrorCode } from "./provider";

// What a failed OpenAI call returns and logs (ADR 0013). The provider's message
// is used for neither: it can quote the input or part of the key.

export const failureMessage = "The AI provider could not complete the call.";

// A 429 that no retry will fix is named by one of these, in its type or its code.
// https://developers.openai.com/api/docs/guides/error-codes
const quotaErrors = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
]);

const invalidRequestStatuses = new Set([400, 401, 403, 404, 422]);

const rateLimitErrors = new Set([
  "rate_limit_exceeded",
  "rate_limit_error",
  "slow_down",
]);

// Besides every "invalid_..." one, such as "invalid_prompt".
const invalidRequestErrors = new Set([
  "bio_policy",
  "context_length_exceeded",
  "data_residency_mismatch",
  "misalignment_policy_violation",
  "model_not_found",
]);

/**
 * For an error that has no HTTP status, as inside a stream. `names` are its
 * provider code and type, where it has them.
 */
export function codeOfProviderError(...names: unknown[]): AiErrorCode {
  const known = names.filter((name) => typeof name === "string");

  if (known.some((name) => quotaErrors.has(name))) return "QUOTA_EXHAUSTED";
  if (known.some((name) => rateLimitErrors.has(name))) return "RATE_LIMITED";
  if (known.includes("vector_store_timeout")) return "TIMEOUT";

  const isInvalid = known.some(
    (name) => name.startsWith("invalid_") || invalidRequestErrors.has(name),
  );

  return isInvalid ? "INVALID_REQUEST" : "UNAVAILABLE";
}

/** For an error the SDK threw. A cancelled call is decided before this. */
function codeOfError(error: unknown): AiErrorCode {
  // A subclass of APIConnectionError, so it comes first.
  if (error instanceof APIConnectionTimeoutError) return "TIMEOUT";
  if (error instanceof APIConnectionError) return "UNAVAILABLE";
  if (!(error instanceof APIError)) return "UNAVAILABLE";

  const { status, type, code } = error;

  if (!status) return codeOfProviderError(code, type);

  if (status === 429) {
    const isQuota = [type, code].some((value) => quotaErrors.has(value ?? ""));

    return isQuota ? "QUOTA_EXHAUSTED" : "RATE_LIMITED";
  }
  if (status === 408) return "TIMEOUT";
  if (invalidRequestStatuses.has(status)) return "INVALID_REQUEST";

  return "UNAVAILABLE";
}

export type ProviderFailure = {
  code: AiErrorCode;
  status?: number;
  providerCode?: unknown;
  providerRequestId?: unknown;
};

/** What the log of a failed call takes from the error. */
export function failureOf(error: unknown): ProviderFailure {
  const code = codeOfError(error);

  if (!(error instanceof APIError)) return { code };

  return {
    code,
    status: error.status,
    providerCode: error.code,
    providerRequestId: error.requestID,
  };
}

export function logFailure({
  code,
  status,
  providerCode,
  providerRequestId,
}: ProviderFailure): void {
  logger.error(
    {
      code,
      status,
      // The logger prints these as they are, so free text is left out here.
      providerCode: asIdentifier(providerCode),
      providerRequestId: asIdentifier(providerRequestId),
    },
    "AI provider call failed",
  );
}
