// Also loaded by playwright.config.ts, so it does not import "vitest".

/** Obviously fake keys, for tests that replace `fetch`. */
export const fakeTurnstileEnv = {
  TURNSTILE_SITE_KEY: "fake-turnstile-site-key-for-tests-only",
  TURNSTILE_SECRET_KEY: "fake-turnstile-secret-for-tests-only",
};

/**
 * Cloudflare's public test keys that always pass, for the end-to-end tests. The
 * secret accepts only the dummy token.
 */
export const testTurnstileEnv = {
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
};

export const dummyTurnstileToken = "XXXX.DUMMY.TOKEN.XXXX";
