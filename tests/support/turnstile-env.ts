// Also loaded by playwright.config.ts, so it does not import "vitest".

/** An obviously fake secret, for tests that replace `fetch`. */
export const fakeTurnstileEnv = {
  TURNSTILE_SECRET_KEY: "fake-turnstile-secret-for-tests-only",
};

/**
 * Cloudflare's public test secret that always passes, for the end-to-end tests.
 * It accepts only the dummy token.
 */
export const testTurnstileEnv = {
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
};

export const dummyTurnstileToken = "XXXX.DUMMY.TOKEN.XXXX";
