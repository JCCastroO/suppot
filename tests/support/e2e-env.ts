// Also loaded by playwright.config.ts, so it does not import "vitest".

// A line that sets a variable, commented out or not.
const assignment = /^[ \t]*(?:#[ \t]*)?(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=/gm;

/**
 * Every variable named in the text of .env.example, set to an empty value.
 * Next.js does not replace a variable that is already set with the one of an
 * env file, and the app treats an empty value as unset (ADR 0015).
 */
export function emptyVariables(envExample: string): Record<string, string> {
  return Object.fromEntries(
    Array.from(envExample.matchAll(assignment), ([, name]) => [name, ""]),
  );
}
