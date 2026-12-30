// Also loaded by playwright.config.ts, so it does not import "vitest".

/** Obviously fake values of the admin variables, in a valid format. */
export const fakeAdminEnv = {
  // No password has this hash.
  ADMIN_PASSWORD_HASH: `$argon2id$v=19$m=19456,t=2,p=1$${"A".repeat(22)}$${"A".repeat(43)}`,
  SESSION_SECRET: "fake-session-secret-for-tests-only",
};
