import { type APIResponse, expect, test } from "@playwright/test";

// Admin pages stay out of search engines and public caches (spec 06,
// requirement 7). All requests are signed out.

function expectPrivate(response: APIResponse) {
  const headers = response.headers();
  expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
  expect(headers["cache-control"]).toContain("no-store");
  expect(headers["cache-control"]).not.toContain("public");
  expect(headers["cache-control"]).not.toContain("s-maxage");
}

const responses = [
  // Prerendered: without the rule, shared caches may keep it for a year.
  { name: "the login page", path: "/admin/login", status: 200 },
  { name: "a signed-out request", path: "/admin/documents", status: 200 },
  { name: "/admin itself", path: "/admin", status: 404 },
  // No page has these paths, so they stand for the pages added later.
  { name: "a missing page", path: "/admin/not-a-page", status: 404 },
  { name: "a nested missing page", path: "/admin/a/b/c", status: 404 },
];

for (const { name, path, status } of responses) {
  test(`${name} is not indexed or cached publicly`, async ({ request }) => {
    const response = await request.get(path);

    expect(response.status()).toBe(status);
    expectPrivate(response);
  });
}

test("the home page keeps its headers", async ({ request }) => {
  const response = await request.get("/");

  expect(response.status()).toBe(200);
  expect(response.headers()["x-robots-tag"]).toBeUndefined();
  // Rendered for each request, for the current site key (ADR 0025).
  expect(response.headers()["cache-control"]).toBe(
    "private, no-cache, no-store, max-age=0, must-revalidate",
  );
});
