import { once } from "node:events";
import {
  Agent,
  type ClientRequest,
  type IncomingHttpHeaders,
  request,
} from "node:http";
import { expect, type Page, test } from "@playwright/test";

import { fakeAdminPassword } from "../support/admin-env";

// An upload that is too large gets its whole 413 from the built server (spec 07,
// ADR 0018). Mocks do not show what Node and Next.js do with the socket. The
// client is node:http, to choose between a Content-Length and chunks. No
// database is needed: the answer comes before any query.

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.6" } });

const elevenMegabytes = 11 * 1024 * 1024;

const multipartBody = Buffer.concat([
  Buffer.from(
    "--boundary\r\n" +
      'Content-Disposition: form-data; name="file"; filename="large.pdf"\r\n' +
      "Content-Type: application/pdf\r\n\r\n",
  ),
  Buffer.alloc(elevenMegabytes, "a"),
  Buffer.from("\r\n--boundary--\r\n"),
]);

/**
 * Writes the body in pieces and ends the request. Not with pipe(), which stops
 * for good when the answer arrives before the body was sent.
 */
function writeInPieces(outgoing: ClientRequest, body: Buffer, from = 0) {
  if (from >= body.length) {
    outgoing.end();
    return;
  }
  const next = from + 64 * 1024;
  outgoing.write(body.subarray(from, next), (error) => {
    if (!error) writeInPieces(outgoing, body, next);
  });
}

type Answer = {
  status: number | undefined;
  headers: IncomingHttpHeaders;
  text: string;
  /** Whether the client could write the whole body. */
  sent: Promise<boolean>;
  reusedSocket: boolean;
};

/**
 * One request, whose body is written in pieces. Without a Content-Length,
 * Node sends it chunked. An error after the answer started is ignored, as the
 * server may close while the body is still being written.
 */
function send(
  url: URL,
  headers: Record<string, string>,
  { body, agent }: { body?: Buffer; agent?: Agent } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      method: body ? "POST" : "GET",
      headers,
      agent,
    });
    const sent = once(outgoing, "finish").then(
      () => true,
      () => false,
    );
    let answered = false;

    outgoing.on("error", (error) => {
      if (!answered) reject(error);
    });
    outgoing.on("response", (response) => {
      answered = true;
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () =>
        resolve({
          status: response.statusCode,
          headers: response.headers,
          text: Buffer.concat(chunks).toString("utf8"),
          sent,
          reusedSocket: outgoing.reusedSocket,
        }),
      );
    });

    if (body) writeInPieces(outgoing, body);
    else outgoing.end();
  });
}

async function sessionCookie(page: Page): Promise<string> {
  await page.goto("/admin/login");
  await page
    .getByLabel("Password")
    .filter({ visible: true })
    .fill(fakeAdminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/admin/documents");

  const [cookie] = await page.context().cookies();
  return `${cookie.name}=${cookie.value}`;
}

async function uploadHeaders(page: Page, baseURL: string) {
  return {
    cookie: await sessionCookie(page),
    // Without it the answer is 403.
    origin: new URL(baseURL).origin,
    "content-type": "multipart/form-data; boundary=boundary",
  };
}

const tooLarge = {
  error: {
    code: "DOCUMENT_TOO_LARGE",
    message: "This file is too large. The limit is 10 MB. Try splitting it.",
    requestId: expect.any(String),
  },
};

test("an 11 MB upload with a Content-Length gets the whole 413", async ({
  page,
  baseURL,
}) => {
  const headers = await uploadHeaders(page, baseURL!);
  // One connection, to see that the server can go on using it.
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });

  try {
    const answer = await send(
      new URL("/api/documents", baseURL),
      { ...headers, "content-length": String(multipartBody.length) },
      { body: multipartBody, agent },
    );

    expect(answer.status).toBe(413);
    expect(JSON.parse(answer.text)).toEqual(tooLarge);
    expect(answer.headers.connection).not.toBe("close");
    // Node reads and drops the body that the handler left untouched.
    expect(await answer.sent).toBe(true);
    const next = await send(new URL("/api/health", baseURL), {}, { agent });
    expect(next.status).toBe(200);
    expect(next.reusedSocket).toBe(true);
  } finally {
    agent.destroy();
  }
});

test("an 11 MB upload without a Content-Length gets the whole 413", async ({
  page,
  baseURL,
}) => {
  const headers = await uploadHeaders(page, baseURL!);

  const answer = await send(new URL("/api/documents", baseURL), headers, {
    body: multipartBody,
  });

  expect(answer.status).toBe(413);
  expect(JSON.parse(answer.text)).toEqual(tooLarge);
  expect(answer.headers.connection).toBe("close");
});
