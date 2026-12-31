import {
  type APIRequestContext,
  type APIResponse,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { fakeAdminPassword } from "../support/admin-env";
import { buildPdf } from "../support/build-pdf";
import { resetDatabase } from "../support/e2e-database";
import { dummyTurnstileToken } from "../support/turnstile-env";

// `POST /api/messages` on the built server (spec 08), with the fake provider of
// playwright.config.ts. Its vectors are similar for texts that share words.

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.11" } });

const refunds = "Secret refunds for returned shoes take five working days.";
const question = "Do secret refunds for returned shoes take five days?";

async function uploadManual(page: Page, baseURL: string) {
  await page.goto("/admin/login");
  await page
    .getByLabel("Password")
    .filter({ visible: true })
    .fill(fakeAdminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/admin/documents");

  const response = await page.request.post("/api/documents", {
    headers: { origin: new URL(baseURL).origin },
    multipart: {
      file: {
        name: "manual.pdf",
        mimeType: "application/pdf",
        // The answer is on page 2, so that the page is not right by chance.
        buffer: Buffer.from(
          buildPdf([["Bananas grow in warm climates."], [refunds]]),
        ),
      },
    },
  });
  expect(response.status()).toBe(201);
}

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
