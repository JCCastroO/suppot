import { expect, test } from "@playwright/test";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";

import { resetDatabase } from "../support/e2e-database";
import { dummyTurnstileToken } from "../support/turnstile-env";

// A real disconnect on the built server (spec 08, requirement 12). A lock on
// the chunks holds the search, so that the visitor leaves while it runs.

const question = "Do secret refunds take five days?";

/**
 * Asks and waits for the `start` event. The returned function closes the
 * socket.
 */
function ask(baseURL: string): Promise<() => void> {
  const body = JSON.stringify({
    question,
    turnstileToken: dummyTurnstileToken,
  });

  return new Promise((resolve, reject) => {
    const asked = request(
      new URL("/api/messages", baseURL),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          "x-forwarded-for": "192.0.2.13",
        },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
          if (!text.includes("event: start\n")) return;
          resolve(() => asked.destroy());
        });
        response.on("end", () => reject(new Error(`No start event: ${text}`)));
      },
    );
    asked.on("error", reject);
    asked.end(body);
  });
}

test("a visitor who leaves during the search gets one error reply", async ({
  baseURL,
}) => {
  await resetDatabase();
  const database = new Client({
    connectionString: process.env.E2E_DATABASE_URL,
  });
  await database.connect();

  const replies = async () =>
    (
      await database.query(
        `SELECT reply.outcome, reply.content
         FROM messages question
         JOIN messages reply ON reply.reply_to_id = question.id
         WHERE question.content = $1`,
        [question],
      )
    ).rows;

  try {
    await database.query("BEGIN");
    await database.query("LOCK TABLE chunks IN ACCESS EXCLUSIVE MODE");

    const leave = await ask(baseURL!);
    await expect
      .poll(async () => {
        await database.query("SELECT pg_stat_clear_snapshot()");
        const { rowCount } = await database.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        return rowCount;
      })
      .toBe(1);
    leave();
    // Nothing shows that the server has seen the close. Locally it takes
    // milliseconds.
    await sleep(1_000);
    expect(await replies()).toEqual([]);

    await database.query("ROLLBACK");

    // Without the disconnect, the reply would be `not_found`, with its text.
    await expect.poll(replies).toEqual([{ outcome: "error", content: "" }]);
  } finally {
    await database.end();
  }
});
