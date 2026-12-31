import {
  type APIRequestContext,
  type APIResponse,
  expect,
  test,
} from "@playwright/test";

import { resetDatabase } from "../support/e2e-database";
import { dummyTurnstileToken } from "../support/turnstile-env";
import { uploadManual } from "../support/upload-manual";

// `POST /api/messages` on the built server (spec 08), with the fake provider of
// playwright.config.ts. Its vectors are similar for texts that share words.

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.11" } });

const question = "Do secret refunds for returned shoes take five days?";

const ask = (request: APIRequestContext, conversationId?: string) =>
  request.post("/api/messages", {
    data: {
      conversationId,
      question,
      // Only a new conversation is checked.
      turnstileToken: conversationId ? undefined : dummyTurnstileToken,
    },
  });

async function eventsOf(response: APIResponse) {
  expect(response.status()).toBe(200);
  const headers = response.headers();
  expect(headers["content-type"]).toBe("text/event-stream");
  expect(headers["cache-control"]).toBe("no-store, no-transform");
  expect(headers["content-encoding"]).toBeUndefined();

  return (await response.text())
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const [event, data] = block.split("\n");
      return {
        event: event.replace("event: ", ""),
        data: JSON.parse(data.replace("data: ", "")),
      };
    });
}

async function expectAnswered(response: APIResponse) {
  const events = await eventsOf(response);

  expect(events[0].event).toBe("start");
  expect(events.at(-1)).toMatchObject({
    event: "done",
    data: {
      outcome: "answered",
      sources: [{ documentName: "manual.pdf", page: 2 }],
    },
  });
  return events[0].data.conversationId as string;
}

test("answers from an uploaded PDF, only the visitor in the conversation", async ({
  page,
  baseURL,
  browser,
}) => {
  await resetDatabase();
  await uploadManual(page, baseURL!);
  const visitor = await browser.newContext();
  const stranger = await browser.newContext();

  try {
    const conversationId = await expectAnswered(await ask(visitor.request));
    const again = await ask(visitor.request, conversationId);
    expect(again.headers()["set-cookie"]).toBeUndefined();
    expect(await expectAnswered(again)).toBe(conversationId);

    // Without a cookie, and then with one of its own.
    expect((await ask(stranger.request, conversationId)).status()).toBe(404);
    await expectAnswered(await ask(stranger.request));
    expect((await ask(stranger.request, conversationId)).status()).toBe(404);
  } finally {
    await visitor.close();
    await stranger.close();
  }
});
