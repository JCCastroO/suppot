// The bot check of the first message of a conversation: Cloudflare Turnstile
// (spec 09, ADR 0024). The token and the secret are never logged.

import "server-only";
import { z } from "zod";

import { getTurnstileConfig } from "@/shared/config";
import { asIdentifier, logger } from "@/shared/lib/logger";
import { err, ok, type Result } from "@/shared/lib/result";

const siteverifyUrl =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** The longest token that Cloudflare gives. */
const maxTokenLength = 2048;

/** For the whole call, the reading of the reply included. */
const timeoutMs = 5000;

// Cloudflare's public test secrets: always passes, always fails, and token
// already spent.
const testSecret = /^[123]x0{31}AA$/;

// The error codes that blame the token. Any other code, such as one for a wrong
// secret, is a fault of ours or of Cloudflare.
const tokenErrorCodes = new Set([
  "missing-input-response",
  "invalid-input-response",
  "timeout-or-duplicate",
]);

const replySchema = z.object({
  success: z.boolean(),
  "error-codes": z.array(z.string()).optional(),
});

let testSecretReported = false;

function reportTestSecret(secret: string): void {
  if (testSecretReported || !testSecret.test(secret)) return;
  testSecretReported = true;
  logger.warn("The bot check uses a Cloudflare test secret: it stops no bot");
}

const refused = () =>
  err(
    "BOT_CHECK_FAILED",
    "We couldn't verify your request. Reload the page and try again.",
  );

/**
 * Asks Cloudflare whether the widget's token is valid. Only a valid reply with
 * `success: true` passes: every failure refuses. A token is asked about once,
 * without a cache or a retry. The visitor's IP address is not sent.
 */
export async function verifyVisitor(
  token: string | undefined,
): Promise<Result<void, "BOT_CHECK_FAILED">> {
  if (!token || token.length > maxTokenLength) {
    logger.warn("The bot check got no usable token");
    return refused();
  }

  const { TURNSTILE_SECRET_KEY: secret } = getTurnstileConfig();
  reportTestSecret(secret);

  let status: number | undefined;
  let body: unknown;
  try {
    // Not the signal of the visitor: only the time limit stops the call.
    const response = await fetch(siteverifyUrl, {
      method: "POST",
      body: new URLSearchParams({ secret, response: token }),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    body = await response.json();
  } catch (error) {
    logger.error({ status, err: error }, "The bot check could not be made");
    return refused();
  }

  // The body is read whatever the status, for its error codes.
  const reply = replySchema.safeParse(body);
  const statusOk = status >= 200 && status < 300;
  if (reply.success && reply.data.success && statusOk) return ok(undefined);

  const codes = reply.data?.["error-codes"] ?? [];
  const fields = { status, errorCodes: codes.map(asIdentifier) };

  if (
    reply.data?.success === false &&
    codes.length > 0 &&
    codes.every((code) => tokenErrorCodes.has(code))
  ) {
    logger.warn(fields, "The bot check refused the token");
  } else {
    logger.error(fields, "The bot check failed");
  }
  return refused();
}
