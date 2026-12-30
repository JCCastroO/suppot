// Also loaded by playwright.config.ts, so it does not import "vitest".

/** Obviously fake values of the admin variables, in a valid format. */
export const fakeAdminEnv = {
  // No password has this hash.
  ADMIN_PASSWORD_HASH: `$argon2id$v=19$m=19456,t=2,p=1$${"A".repeat(22)}$${"A".repeat(43)}`,
  SESSION_SECRET: "fake-session-secret-for-tests-only",
};

/** For the end-to-end tests, which sign in: its hash is of this password. */
export const fakeAdminPassword = "fake admin password for tests";

export const signInAdminEnv = {
  ...fakeAdminEnv,
  ADMIN_PASSWORD_HASH:
    "$argon2id$v=19$m=19456,t=2,p=1$2fJYHjhStFt+PlN2f+fIUA$82HPaR0QCI1btH3OkTWrH/jxmBKGOoZxun//zrlCApA",
};
