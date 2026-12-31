import { expect, test } from "@playwright/test";

import {
  deleteGlobalRow,
  resetDatabase,
  setGlobalCost,
} from "../support/e2e-database";
import { dummyTurnstileToken } from "../support/turnstile-env";

// A limit on the built server (spec 09): the question is refused before the
// stream starts.

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.14" } });

test("a question at the monthly cap gets 503", async ({ request }) => {
  await resetDatabase();
  // The app counts by the UTC day. The cap is the default of 3 dollars.
  const today = new Date().toISOString().slice(0, 10);

  try {
    await setGlobalCost(today, 3_000_000);

    const response = await request.post("/api/messages", {
      data: {
        question: "Do secret refunds take five days?",
        turnstileToken: dummyTurnstileToken,
      },
    });

    expect(response.status()).toBe(503);
    expect(response.headers()["content-type"]).toBe("application/json");
    expect(await response.json()).toMatchObject({
      error: {
        code: "DEMO_PAUSED",
        message:
          "The demo has reached its monthly budget. It will be back next month.",
      },
    });
  } finally {
    // The other tests share the database, and must not find the demo paused.
    await deleteGlobalRow(today);
  }
});
